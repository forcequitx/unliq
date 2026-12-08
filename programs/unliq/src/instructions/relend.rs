/*! Owner moves money from their Phoenix cross account back into the reserve in one instruction: Phoenix withdrawal, Ember
unwrap, deposit. Each leg is measured, so a withdrawal Phoenix only queued is refused instead of being paid from the wallet. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::shared::accounting::{credit_deposit, drawn_cross_unit, lend_share, read_reserve};
use super::shared::guard::guard_signer;
use crate::constants::TOKEN_PROGRAM_ID;
use crate::cpi::{Ember, JupiterLend, PhoenixWithdrawal, token_transfer};
use crate::error::UnliqError;
use crate::events::{EVENT_RELEND, Event, emit};
use crate::external::{self, owned_balance, require_key, require_program};
use crate::parse::{AccountCursor, Reader};
use crate::state::{Ledger, load_mut};

/** Accounts: owner (signer), ledger, owner_usdc, owner_canonical, guard, guard_usdc, usdc_mint, canonical_mint, token_program,
cross_trader, cross_unit (writable; subaccount-0 unit address, existing or not), Phoenix, log authority, global config, PerpAssetMap,
global vault, withdraw queue, the 3 Ember and 15 Jupiter accounts, arenas. Data: arena counts (u8, u8), amount u64. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let (global_trader_index_count, active_trader_buffer_count) = reader.arena_counts()?;
    let amount = reader.u64()?;
    reader.finish()?;
    if amount == 0 {
        return Err(UnliqError::InvalidInstruction.into());
    }

    let accounts = RelendAccounts::parse(accounts, global_trader_index_count, active_trader_buffer_count)?;
    let mut ledger = load_mut::<Ledger>(accounts.ledger, program_id)?;
    accounts.bind(&ledger)?;
    let mut cross_unit = drawn_cross_unit(accounts.cross_unit, &ledger.owner, None, program_id)?;
    let unwrapped = accounts.withdraw_from_cross(&ledger, amount)?;
    if let Some(cross) = cross_unit.as_mut() {
        cross.cross_money_moved_out(amount);
    }

    token_transfer(accounts.owner_usdc, accounts.guard_usdc, accounts.owner, unwrapped, &[])?;
    let reserve = read_reserve(&ledger, accounts.guard_usdc, accounts.jupiter.guard_jl, accounts.jupiter.lending)?;
    let to_lend = lend_share(&ledger, unwrapped, &reserve);
    if to_lend > 0 {
        guard_signer!(ledger, signer);
        accounts.jupiter.deposit(accounts.guard, accounts.guard_usdc, accounts.ember.usdc_mint, accounts.token_program, to_lend, &signer)?;
    }
    credit_deposit(&mut ledger, unwrapped, amount)?;

    emit(&Event {
        owner: ledger.owner,
        amount: unwrapped,
        tertiary: to_lend,
        kind: EVENT_RELEND,
        ..Event::default()
    });
    Ok(())
}

/** The accounts `relend` reads, in instruction order. */
struct RelendAccounts<'a> {
    owner: &'a AccountInfo,
    ledger: &'a AccountInfo,
    owner_usdc: &'a AccountInfo,
    owner_canonical: &'a AccountInfo,
    guard: &'a AccountInfo,
    guard_usdc: &'a AccountInfo,
    token_program: &'a AccountInfo,
    cross_trader: &'a AccountInfo,
    cross_unit: &'a AccountInfo,
    withdrawal: PhoenixWithdrawal<'a>,
    ember: Ember<'a>,
    jupiter: JupiterLend<'a>,
}

impl<'a> RelendAccounts<'a> {
    fn parse(accounts: &'a [AccountInfo], global_trader_index_count: usize, active_trader_buffer_count: usize) -> Result<Self, ProgramError> {
        let mut cursor = AccountCursor::new(accounts);
        let owner = cursor.signer()?;
        let ledger = cursor.next()?;
        let owner_usdc = cursor.next()?;
        let owner_canonical = cursor.next()?;
        let guard = cursor.next()?;
        let guard_usdc = cursor.next()?;
        let usdc_mint = cursor.next()?;
        let canonical_mint = cursor.next()?;
        let token_program = cursor.next()?;
        let cross_trader = cursor.next()?;
        let cross_unit = cursor.next()?;
        let phoenix = cursor.next()?;
        let log_authority = cursor.next()?;
        let global_config = cursor.next()?;
        let perp_asset_map = cursor.next()?;
        let global_vault = cursor.next()?;
        let withdraw_queue = cursor.next()?;
        let ember = Ember::parse(&mut cursor, usdc_mint, canonical_mint)?;
        let jupiter = JupiterLend::parse(&mut cursor)?;
        let global_trader_index = cursor.slice(global_trader_index_count)?;
        let active_trader_buffer = cursor.slice(active_trader_buffer_count)?;
        cursor.finish()?;
        require_program(token_program, &TOKEN_PROGRAM_ID)?;
        let withdrawal = PhoenixWithdrawal { phoenix, log_authority, global_config, perp_asset_map, global_vault, withdraw_queue, global_trader_index, active_trader_buffer };
        Ok(Self { owner, ledger, owner_usdc, owner_canonical, guard, guard_usdc, token_program, cross_trader, cross_unit, withdrawal, ember, jupiter })
    }

    /** Checks the signer owns `ledger`, the guard, mint and cross accounts are the ledger's, and the Phoenix and Ember accounts
    are the venues' own. */
    fn bind(&self, ledger: &Ledger) -> Result<(), ProgramError> {
        require_key(self.owner, &ledger.owner)?;
        require_key(self.guard, &ledger.guard)?;
        require_key(self.guard_usdc, &ledger.guard_usdc)?;
        require_key(self.ember.usdc_mint, &ledger.usdc_mint)?;
        require_key(self.ember.canonical_mint, &ledger.canonical_mint)?;
        require_key(self.cross_trader, &ledger.cross_trader)?;
        let global = external::phoenix_global(self.withdrawal.global_config)?;
        self.withdrawal.validate(&global.global_vault, &global.perp_asset_map)?;
        self.ember.validate()
    }

    /** Withdraws `amount` from the cross account (Phoenix takes exactly `amount`, or queues all of it) and unwraps it to USDC in the
    owner's wallet. Phoenix may keep a fee from the amount, so the USDC that arrived is measured and returned; a queued withdrawal,
    or an unwrap that returned nothing, is refused. */
    fn withdraw_from_cross(&self, ledger: &Ledger, amount: u64) -> Result<u64, ProgramError> {
        let canonical_before = owned_balance(self.owner_canonical, &ledger.owner, &ledger.canonical_mint)?;
        self.withdrawal.withdraw(self.owner, self.cross_trader, self.owner_canonical, self.token_program, amount)?;
        let received = owned_balance(self.owner_canonical, &ledger.owner, &ledger.canonical_mint)?
            .checked_sub(canonical_before)
            .ok_or(UnliqError::MathUnderflow)?;
        if received == 0 {
            return Err(UnliqError::WithdrawalQueued.into());
        }

        let usdc_before = owned_balance(self.owner_usdc, &ledger.owner, &ledger.usdc_mint)?;
        self.ember.unwrap_to_usdc(self.owner, self.owner_usdc, self.owner_canonical, self.token_program, received, &[])?;
        let unwrapped = owned_balance(self.owner_usdc, &ledger.owner, &ledger.usdc_mint)?
            .checked_sub(usdc_before)
            .ok_or(UnliqError::MathUnderflow)?;
        if unwrapped == 0 {
            return Err(UnliqError::UnwrapReturnedNothing.into());
        }
        Ok(unwrapped)
    }
}
