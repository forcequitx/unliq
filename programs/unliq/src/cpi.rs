/*! Cross-program calls to Hawkeye, Phoenix, Ember, Jupiter Lend and SPL Token. Calls that act for the guard PDA pass its signer
seeds; Hawkeye views and calls the owner signs in the transaction pass none. */

use phoenix_rise::ix::cpi::{CpiScratch, ember, phoenix};
use phoenix_rise::ix::hawkeye::{ViewAssetParams, ViewAssetReturn, ViewMarginReturn, decode_hawkeye_return};
use phoenix_rise::ix::{HawkeyeInstruction, PhoenixInstruction};
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::{get_return_data, slice_invoke_signed};
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::constants::{
    EMBER_PROGRAM_ID, EMBER_STATE, EMBER_VAULT, HAWKEYE_PROGRAM_ID, JUPITER_LEND_PROGRAM_ID,
    JUPITER_LIQUIDITY_PROGRAM_ID, MAX_ARENA_ACCOUNTS, PHOENIX_GLOBAL_CONFIG, PHOENIX_LOG_AUTHORITY, PHOENIX_PROGRAM_ID,
    TOKEN_PROGRAM_ID,
};
use crate::error::UnliqError;
use crate::external::{require_key, require_program};
use crate::parse::AccountCursor;

/** Largest number of fixed accounts, besides the arenas, of any Phoenix instruction Unliq calls (`WithdrawFunds`). */
const PHOENIX_FIXED_ACCOUNTS: usize = 10;
const SCRATCH_ACCOUNTS: usize = PHOENIX_FIXED_ACCOUNTS + 2 * MAX_ARENA_ACCOUNTS;
/** Hawkeye views take Phoenix, the global config, the PerpAssetMap and the trader besides the arenas. */
const HAWKEYE_FIXED_ACCOUNTS: usize = 4;
/** `WithdrawToTargetLeverage` takes eight fixed accounts besides the arenas. */
const WITHDRAW_TO_TARGET_FIXED_ACCOUNTS: usize = 8;
/** Account counts of Jupiter Lend's deposit and withdraw instructions. */
const JUPITER_DEPOSIT_ACCOUNTS: usize = 17;
const JUPITER_WITHDRAW_ACCOUNTS: usize = 18;
/** Anchor-style instruction data: 8-byte discriminator plus one u64 amount. */
const DISCRIMINATOR_AND_U64: usize = 16;

/** A CPI built on the heap so call sites keep small stack frames. */
struct DynamicCpi<'a> {
    metas: Vec<AccountMeta<'a>>,
    infos: Vec<&'a AccountInfo>,
}

impl<'a> DynamicCpi<'a> {
    fn with_capacity(capacity: usize) -> Self {
        Self { metas: Vec::with_capacity(capacity), infos: Vec::with_capacity(capacity) }
    }

    fn push(&mut self, account: &'a AccountInfo, writable: bool, signer: bool) {
        self.metas.push(AccountMeta::new(account.key(), writable, signer));
        self.infos.push(account);
    }

    fn push_all(&mut self, accounts: &'a [AccountInfo], writable: bool) {
        for account in accounts {
            self.push(account, writable, false);
        }
    }

    fn invoke(&self, program: &AccountInfo, data: &[u8], signers: &[Signer]) -> Result<(), ProgramError> {
        let instruction = Instruction { program_id: program.key(), data, accounts: &self.metas };
        slice_invoke_signed(&instruction, &self.infos, signers)
    }
}

/** Instruction data of an 8-byte discriminator followed by one little-endian u64. */
fn discriminator_and_u64(discriminator: &[u8; 8], value: u64) -> [u8; DISCRIMINATOR_AND_U64] {
    let mut data = [0u8; DISCRIMINATOR_AND_U64];
    data[..8].copy_from_slice(discriminator);
    data[8..].copy_from_slice(&value.to_le_bytes());
    data
}

/** Phoenix accounts every Phoenix call names, pinned to Phoenix's own addresses; the PerpAssetMap is the one Phoenix's global
config names, and the arenas are present, bounded and owned by Phoenix (Phoenix itself checks their order and completeness). */
fn validate_phoenix(
    phoenix: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    perp_asset_map: &AccountInfo,
    expected_perp_asset_map: &Pubkey,
    global_trader_index: &[AccountInfo],
    active_trader_buffer: &[AccountInfo],
) -> Result<(), ProgramError> {
    require_program(phoenix, &PHOENIX_PROGRAM_ID)?;
    require_key(log_authority, &PHOENIX_LOG_AUTHORITY)?;
    require_key(global_config, &PHOENIX_GLOBAL_CONFIG)?;
    require_key(perp_asset_map, expected_perp_asset_map)?;
    if global_trader_index.is_empty()
        || active_trader_buffer.is_empty()
        || global_trader_index.len() > MAX_ARENA_ACCOUNTS
        || active_trader_buffer.len() > MAX_ARENA_ACCOUNTS
    {
        return Err(UnliqError::InvalidInstruction.into());
    }
    for arena in global_trader_index.iter().chain(active_trader_buffer) {
        if !arena.is_owned_by(&PHOENIX_PROGRAM_ID) {
            return Err(UnliqError::InvalidAccountOwner.into());
        }
    }
    Ok(())
}

/** Phoenix accounts for an owner-signed `WithdrawFunds` from the owner's cross account into their Phoenix-token account. */
pub struct PhoenixWithdrawal<'a> {
    pub phoenix: &'a AccountInfo,
    pub log_authority: &'a AccountInfo,
    pub global_config: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    pub global_vault: &'a AccountInfo,
    pub withdraw_queue: &'a AccountInfo,
    pub global_trader_index: &'a [AccountInfo],
    pub active_trader_buffer: &'a [AccountInfo],
}

impl<'a> PhoenixWithdrawal<'a> {
    pub fn validate(&self, expected_global_vault: &Pubkey, expected_perp_asset_map: &Pubkey) -> Result<(), ProgramError> {
        require_key(self.global_vault, expected_global_vault)?;
        validate_phoenix(
            self.phoenix,
            self.log_authority,
            self.global_config,
            self.perp_asset_map,
            expected_perp_asset_map,
            self.global_trader_index,
            self.active_trader_buffer,
        )
    }

    /** `amount` of Phoenix tokens from `trader_account` to `destination`; the owner signed the transaction. Over Phoenix's
    withdraw throttle this succeeds but only queues the request, so callers measure what arrived. */
    pub fn withdraw(&self, owner: &'a AccountInfo, trader_account: &'a AccountInfo, destination: &'a AccountInfo, token_program: &'a AccountInfo, amount: u64) -> Result<(), ProgramError> {
        let withdraw = phoenix::PhoenixWithdraw {
            phoenix_program: self.phoenix,
            log_authority: self.log_authority,
            global_config: self.global_config,
            trader: owner,
            trader_account,
            perp_asset_map: self.perp_asset_map,
            global_vault: self.global_vault,
            trader_token_account: destination,
            token_program,
            global_trader_index: self.global_trader_index,
            active_trader_buffer: self.active_trader_buffer,
            withdraw_queue: self.withdraw_queue,
        };
        let mut scratch = Box::new(CpiScratch::<'a, SCRATCH_ACCOUNTS, { phoenix::PhoenixWithdraw::DATA_LEN }>::new(self.phoenix));
        withdraw.invoke(phoenix::PhoenixWithdrawArgs { amount }, &mut scratch)
    }
}

/** Phoenix and Hawkeye accounts shared by every venue call, validated once. */
pub struct Venue<'a> {
    pub hawkeye: &'a AccountInfo,
    pub phoenix: &'a AccountInfo,
    pub log_authority: &'a AccountInfo,
    pub global_config: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    pub global_trader_index: &'a [AccountInfo],
    pub active_trader_buffer: &'a [AccountInfo],
}

impl<'a> Venue<'a> {
    pub fn validate(&self, expected_perp_asset_map: &Pubkey) -> Result<(), ProgramError> {
        require_program(self.hawkeye, &HAWKEYE_PROGRAM_ID)?;
        validate_phoenix(
            self.phoenix,
            self.log_authority,
            self.global_config,
            self.perp_asset_map,
            expected_perp_asset_map,
            self.global_trader_index,
            self.active_trader_buffer,
        )
    }

    fn hawkeye_call(&self, trader: &'a AccountInfo, data: &[u8]) -> Result<(), ProgramError> {
        let mut cpi = DynamicCpi::with_capacity(HAWKEYE_FIXED_ACCOUNTS + self.global_trader_index.len() + self.active_trader_buffer.len());
        cpi.push(self.phoenix, false, false);
        cpi.push(self.global_config, false, false);
        cpi.push_all(self.global_trader_index, false);
        cpi.push_all(self.active_trader_buffer, false);
        cpi.push(self.perp_asset_map, false, false);
        cpi.push(trader, false, false);
        cpi.invoke(self.hawkeye, data, &[])
    }

    /** Phoenix's own margin view of `trader`, read through Hawkeye return data. */
    pub fn view_margin(&self, trader: &'a AccountInfo) -> Result<ViewMarginReturn, ProgramError> {
        self.hawkeye_call(trader, &HawkeyeInstruction::ViewMargin.discriminant())?;
        decode_return::<ViewMarginReturn>("view_margin")
    }

    /** Phoenix's view of one asset held by `trader`. */
    pub fn view_asset(&self, trader: &'a AccountInfo, asset_id: u32) -> Result<ViewAssetReturn, ProgramError> {
        let params = ViewAssetParams { asset_id, _padding: [0; 4] };
        let mut data = [0u8; 8 + core::mem::size_of::<ViewAssetParams>()];
        data[..8].copy_from_slice(&HawkeyeInstruction::ViewMarginForAsset.discriminant());
        data[8..].copy_from_slice(bytemuck::bytes_of(&params));
        self.hawkeye_call(trader, &data)?;
        let view = decode_return::<ViewAssetReturn>("view_margin_for_asset")?;
        if view.asset_id != asset_id {
            return Err(UnliqError::HawkeyeAssetMismatch.into());
        }
        Ok(view)
    }

    /** `DepositFunds` from the guard's Phoenix-token account into the delegated trader. */
    pub fn deposit_funds(&self, delegated: &DelegatedTrader<'a>, guard_canonical: &'a AccountInfo, global_vault: &'a AccountInfo, token_program: &'a AccountInfo, amount: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        require_program(token_program, &TOKEN_PROGRAM_ID)?;
        let deposit = phoenix::PhoenixDeposit {
            phoenix_program: self.phoenix,
            log_authority: self.log_authority,
            global_config: self.global_config,
            trader: delegated.guard,
            trader_token_account: guard_canonical,
            trader_account: delegated.trader,
            global_vault,
            token_program,
            global_trader_index: self.global_trader_index,
            active_trader_buffer: self.active_trader_buffer,
            permission_account: Some(delegated.permission),
        };
        let mut scratch = Box::new(CpiScratch::<'a, SCRATCH_ACCOUNTS, { phoenix::PhoenixDeposit::DATA_LEN }>::new(self.phoenix));
        deposit.invoke_signed(phoenix::PhoenixDepositArgs { amount }, signer, &mut scratch)
    }

    /** `TransferCollateral` between two of the owner's subaccounts, signed by the guard. */
    pub fn transfer_collateral(&self, guard: &'a AccountInfo, source: &'a AccountInfo, destination: &'a AccountInfo, permission: &'a AccountInfo, amount: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        let transfer = phoenix::TransferCollateral {
            phoenix_program: self.phoenix,
            log_authority: self.log_authority,
            global_config: self.global_config,
            trader: guard,
            src_trader_account: source,
            dst_trader_account: destination,
            perp_asset_map: self.perp_asset_map,
            global_trader_index: self.global_trader_index,
            active_trader_buffer: self.active_trader_buffer,
            permission_account: Some(permission),
        };
        let mut scratch = Box::new(CpiScratch::<'a, SCRATCH_ACCOUNTS, { phoenix::TransferCollateral::DATA_LEN }>::new(self.phoenix));
        transfer.invoke_signed(phoenix::TransferCollateralArgs { amount }, signer, &mut scratch)
    }

    /** `WithdrawToTargetLeverage` from an isolated child to its cross parent; same accounts as `TransferCollateral`. */
    pub fn withdraw_to_target_leverage(&self, guard: &'a AccountInfo, child: &'a AccountInfo, parent: &'a AccountInfo, permission: &'a AccountInfo, target_leverage_bps: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        let mut cpi = DynamicCpi::with_capacity(WITHDRAW_TO_TARGET_FIXED_ACCOUNTS + self.global_trader_index.len() + self.active_trader_buffer.len());
        cpi.push(self.phoenix, false, false);
        cpi.push(self.log_authority, false, false);
        cpi.push(self.global_config, false, false);
        cpi.push(guard, false, true);
        cpi.push(child, true, false);
        cpi.push(parent, true, false);
        cpi.push(self.perp_asset_map, false, false);
        cpi.push_all(self.global_trader_index, true);
        cpi.push_all(self.active_trader_buffer, true);
        cpi.push(permission, true, false);
        let data = discriminator_and_u64(&PhoenixInstruction::WithdrawToTargetLeverage.discriminant(), target_leverage_bps);
        cpi.invoke(self.phoenix, &data, signer)
    }
}

/** The guard acting on one of the owner's Phoenix trader accounts through the Phoenix permission the owner granted it. */
pub struct DelegatedTrader<'a> {
    pub guard: &'a AccountInfo,
    pub permission: &'a AccountInfo,
    pub trader: &'a AccountInfo,
}

/** Hawkeye's return data, accepted only from Hawkeye's program id and only at the exact size of `T`. */
fn decode_return<T: bytemuck::Pod>(name: &'static str) -> Result<T, ProgramError> {
    let returned = get_return_data().ok_or(UnliqError::HawkeyeReturnMissing)?;
    if returned.program_id() != &HAWKEYE_PROGRAM_ID {
        return Err(UnliqError::HawkeyeReturnMissing.into());
    }
    decode_hawkeye_return::<T>(returned.as_slice(), name).map_err(|_| UnliqError::HawkeyeReturnMissing.into())
}

/** Ember accounts used to wrap USDC into Phoenix's collateral token and unwrap it back. */
pub struct Ember<'a> {
    pub program: &'a AccountInfo,
    pub state: &'a AccountInfo,
    pub vault: &'a AccountInfo,
    pub usdc_mint: &'a AccountInfo,
    pub canonical_mint: &'a AccountInfo,
}

impl<'a> Ember<'a> {
    /** Reads Ember's program, state and vault at the cursor; the mints come from earlier in the account list. */
    pub fn parse(cursor: &mut AccountCursor<'a>, usdc_mint: &'a AccountInfo, canonical_mint: &'a AccountInfo) -> Result<Self, ProgramError> {
        Ok(Self { program: cursor.next()?, state: cursor.next()?, vault: cursor.next()?, usdc_mint, canonical_mint })
    }

    pub fn validate(&self) -> Result<(), ProgramError> {
        require_program(self.program, &EMBER_PROGRAM_ID)?;
        require_key(self.state, &EMBER_STATE)?;
        require_key(self.vault, &EMBER_VAULT)
    }

    pub fn wrap_usdc(&self, guard: &'a AccountInfo, guard_usdc: &'a AccountInfo, guard_canonical: &'a AccountInfo, token_program: &'a AccountInfo, amount: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        let deposit = ember::EmberDeposit {
            ember_program: self.program,
            trader: guard,
            ember_state: self.state,
            usdc_mint: self.usdc_mint,
            canonical_mint: self.canonical_mint,
            trader_usdc_account: guard_usdc,
            trader_phoenix_account: guard_canonical,
            ember_vault: self.vault,
            token_program,
        };
        let mut scratch = Box::new(CpiScratch::<'a, { ember::EmberDeposit::ACCOUNT_COUNT }, { ember::EmberDeposit::DATA_LEN }>::new(self.program));
        deposit.invoke_signed(ember::EmberDepositArgs { amount }, signer, &mut scratch)
    }

    /** Converts `amount` of `owner`'s Phoenix tokens back into USDC; `signer` holds the guard's seeds when the guard is the
    owner, and is empty when the owner signed the transaction. */
    pub fn unwrap_to_usdc(&self, owner: &'a AccountInfo, owner_usdc: &'a AccountInfo, owner_canonical: &'a AccountInfo, token_program: &'a AccountInfo, amount: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        let withdraw = ember::EmberWithdraw {
            ember_program: self.program,
            trader: owner,
            ember_state: self.state,
            usdc_mint: self.usdc_mint,
            canonical_mint: self.canonical_mint,
            trader_usdc_account: owner_usdc,
            trader_phoenix_account: owner_canonical,
            ember_vault: self.vault,
            token_program,
        };
        let mut scratch = Box::new(CpiScratch::<'a, { ember::EmberWithdraw::ACCOUNT_COUNT }, { ember::EmberWithdraw::MAX_DATA_LEN }>::new(self.program));
        withdraw.invoke_signed(ember::EmberWithdrawArgs { amount: Some(amount) }, signer, &mut scratch)
    }
}

/** Jupiter Lend Earn accounts for USDC, in the order of the instruction's Jupiter block. */
pub struct JupiterLend<'a> {
    pub program: &'a AccountInfo,
    pub guard_jl: &'a AccountInfo,
    pub lending_admin: &'a AccountInfo,
    pub lending: &'a AccountInfo,
    pub f_token_mint: &'a AccountInfo,
    pub supply_token_reserves: &'a AccountInfo,
    pub supply_position: &'a AccountInfo,
    pub rate_model: &'a AccountInfo,
    pub vault: &'a AccountInfo,
    pub claim_account: &'a AccountInfo,
    pub liquidity: &'a AccountInfo,
    pub liquidity_program: &'a AccountInfo,
    pub rewards_rate_model: &'a AccountInfo,
    pub associated_token_program: &'a AccountInfo,
    pub system_program: &'a AccountInfo,
}

const JUPITER_DEPOSIT_DISCRIMINATOR: [u8; 8] = [242, 35, 198, 137, 82, 225, 242, 182];
const JUPITER_WITHDRAW_DISCRIMINATOR: [u8; 8] = [183, 18, 70, 156, 148, 109, 161, 34];
const JUPITER_REDEEM_DISCRIMINATOR: [u8; 8] = [184, 12, 86, 149, 70, 196, 97, 225];

impl<'a> JupiterLend<'a> {
    /** Reads the 15 Jupiter accounts at the cursor and checks the two Jupiter program ids. */
    pub fn parse(cursor: &mut AccountCursor<'a>) -> Result<Self, ProgramError> {
        let jupiter = Self {
            program: cursor.next()?,
            guard_jl: cursor.next()?,
            lending_admin: cursor.next()?,
            lending: cursor.next()?,
            f_token_mint: cursor.next()?,
            supply_token_reserves: cursor.next()?,
            supply_position: cursor.next()?,
            rate_model: cursor.next()?,
            vault: cursor.next()?,
            claim_account: cursor.next()?,
            liquidity: cursor.next()?,
            liquidity_program: cursor.next()?,
            rewards_rate_model: cursor.next()?,
            associated_token_program: cursor.next()?,
            system_program: cursor.next()?,
        };
        jupiter.validate()?;
        Ok(jupiter)
    }

    pub fn validate(&self) -> Result<(), ProgramError> {
        require_program(self.program, &JUPITER_LEND_PROGRAM_ID)?;
        require_program(self.liquidity_program, &JUPITER_LIQUIDITY_PROGRAM_ID)
    }

    /** Moves `amount` USDC from the guard into Jupiter Lend, receiving jlUSDC shares. */
    pub fn deposit(&self, guard: &'a AccountInfo, guard_usdc: &'a AccountInfo, usdc_mint: &'a AccountInfo, token_program: &'a AccountInfo, amount: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        let mut cpi = DynamicCpi::with_capacity(JUPITER_DEPOSIT_ACCOUNTS);
        cpi.push(guard, true, true);
        cpi.push(guard_usdc, true, false);
        cpi.push(self.guard_jl, true, false);
        cpi.push(usdc_mint, false, false);
        cpi.push(self.lending_admin, false, false);
        cpi.push(self.lending, true, false);
        cpi.push(self.f_token_mint, true, false);
        cpi.push(self.supply_token_reserves, true, false);
        cpi.push(self.supply_position, true, false);
        cpi.push(self.rate_model, false, false);
        cpi.push(self.vault, true, false);
        cpi.push(self.liquidity, true, false);
        cpi.push(self.liquidity_program, false, false);
        cpi.push(self.rewards_rate_model, false, false);
        cpi.push(token_program, false, false);
        cpi.push(self.associated_token_program, false, false);
        cpi.push(self.system_program, false, false);
        cpi.invoke(self.program, &discriminator_and_u64(&JUPITER_DEPOSIT_DISCRIMINATOR, amount), signer)
    }

    /** Redeems jlUSDC for exactly `amount` USDC into the guard's USDC account. */
    pub fn withdraw(&self, guard: &'a AccountInfo, guard_usdc: &'a AccountInfo, usdc_mint: &'a AccountInfo, token_program: &'a AccountInfo, amount: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        self.withdraw_accounts(guard, guard_usdc, usdc_mint, token_program).invoke(self.program, &discriminator_and_u64(&JUPITER_WITHDRAW_DISCRIMINATOR, amount), signer)
    }

    /** Burns `shares` jlUSDC for whatever USDC they are worth, into the guard's USDC account; burning every share empties
    the account. */
    pub fn redeem(&self, guard: &'a AccountInfo, guard_usdc: &'a AccountInfo, usdc_mint: &'a AccountInfo, token_program: &'a AccountInfo, shares: u64, signer: &[Signer]) -> Result<(), ProgramError> {
        self.withdraw_accounts(guard, guard_usdc, usdc_mint, token_program).invoke(self.program, &discriminator_and_u64(&JUPITER_REDEEM_DISCRIMINATOR, shares), signer)
    }

    /** The account list Jupiter's `withdraw` and `redeem` share. */
    fn withdraw_accounts(&self, guard: &'a AccountInfo, guard_usdc: &'a AccountInfo, usdc_mint: &'a AccountInfo, token_program: &'a AccountInfo) -> DynamicCpi<'a> {
        let mut cpi = DynamicCpi::with_capacity(JUPITER_WITHDRAW_ACCOUNTS);
        cpi.push(guard, true, true);
        cpi.push(self.guard_jl, true, false);
        cpi.push(guard_usdc, true, false);
        cpi.push(self.lending_admin, false, false);
        cpi.push(self.lending, true, false);
        cpi.push(usdc_mint, false, false);
        cpi.push(self.f_token_mint, true, false);
        cpi.push(self.supply_token_reserves, true, false);
        cpi.push(self.supply_position, true, false);
        cpi.push(self.rate_model, false, false);
        cpi.push(self.vault, true, false);
        cpi.push(self.claim_account, true, false);
        cpi.push(self.liquidity, true, false);
        cpi.push(self.liquidity_program, false, false);
        cpi.push(self.rewards_rate_model, false, false);
        cpi.push(token_program, false, false);
        cpi.push(self.associated_token_program, false, false);
        cpi.push(self.system_program, false, false);
        cpi
    }
}

/** SPL Token transfer, guard-signed when `signer` holds its seeds; a zero amount is skipped. */
pub fn token_transfer(from: &AccountInfo, to: &AccountInfo, authority: &AccountInfo, amount: u64, signer: &[Signer]) -> Result<(), ProgramError> {
    if amount == 0 {
        return Ok(());
    }
    pinocchio_token::instructions::Transfer { from, to, authority, amount }.invoke_signed(signer)
}
