/*! Read-only views of the external accounts Unliq depends on, each checked for its owner and, where the address is pinned or
derived, its address (callers bind the rest to the ledger), plus the generic address and token checks every instruction uses. */

use phoenix_rise_accounts::perp_asset_map::{PerpAssetMap, PerpAssetMetadata};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};
use pinocchio_token::state::TokenAccount;

use crate::constants::{
    ASSOCIATED_TOKEN_PROGRAM_ID, BPF_LOADER_UPGRADEABLE_ID, EMBER_CANONICAL_MINT_OFFSET, EMBER_PROGRAM_ID, EMBER_STATE, EMBER_USDC_MINT_OFFSET,
    JUPITER_LEND_PROGRAM_ID, JUPITER_LIQUIDITY_PROGRAM_ID, JUPITER_LIQUIDITY_SEED, LENDING_DISCRIMINATOR,
    LENDING_EXCHANGE_PRICE_OFFSET, LENDING_F_TOKEN_MINT_OFFSET, LENDING_MIN_LEN, LENDING_MINT_OFFSET,
    LIQUIDITY_STATUS_OFFSET, PHOENIX_GLOBAL_CANONICAL_MINT_OFFSET, PHOENIX_GLOBAL_CONFIG,
    PHOENIX_GLOBAL_PERP_ASSET_MAP_OFFSET, PHOENIX_GLOBAL_VAULT_OFFSET, PHOENIX_PROGRAM_ID, PHOENIX_TRADER_SEED,
    PRICE_UPDATE_V2_DISCRIMINATOR, PROGRAM_DATA_AUTHORITY_FLAG_OFFSET, PROGRAM_DATA_AUTHORITY_OFFSET,
    PROGRAM_DATA_MIN_LEN, PROGRAM_DATA_TAG, PYTH_EXPONENT_FROM_PRICE, PYTH_LEVEL_OFFSET, PYTH_PUBLISH_TIME_FROM_PRICE,
    PYTH_RECEIVER_PROGRAM_ID, SUPPLY_POSITION_AMOUNT_OFFSET, SUPPLY_POSITION_LEN, SUPPLY_POSITION_LIMIT_OFFSET,
    SUPPLY_POSITION_MINT_OFFSET, SUPPLY_POSITION_PROTOCOL_OFFSET, SUPPLY_POSITION_STATUS_OFFSET,
    TOKEN_ACCOUNT_INITIALIZED, TOKEN_ACCOUNT_STATE_OFFSET, TOKEN_PROGRAM_ID,
};
use crate::error::UnliqError;

fn read_pubkey(data: &[u8], offset: usize) -> Result<Pubkey, ProgramError> {
    data.get(offset..offset + 32)
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| UnliqError::InvalidAccountData.into())
}

fn read_u64(data: &[u8], offset: usize) -> Result<u64, ProgramError> {
    data.get(offset..offset + 8)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u64::from_le_bytes)
        .ok_or_else(|| UnliqError::InvalidAccountData.into())
}

fn read_i64(data: &[u8], offset: usize) -> Result<i64, ProgramError> {
    read_u64(data, offset).map(|value| value as i64)
}

fn read_byte(data: &[u8], offset: usize) -> Result<u8, ProgramError> {
    data.get(offset).copied().ok_or_else(|| UnliqError::InvalidAccountData.into())
}

pub fn require_key(account: &AccountInfo, expected: &Pubkey) -> Result<(), ProgramError> {
    if account.key() != expected {
        return Err(UnliqError::InvalidAccountAddress.into());
    }
    Ok(())
}

pub fn require_program(account: &AccountInfo, expected: &Pubkey) -> Result<(), ProgramError> {
    if account.key() != expected {
        return Err(UnliqError::InvalidProgramId.into());
    }
    Ok(())
}

pub(crate) fn require_owner(account: &AccountInfo, program: &Pubkey) -> Result<(), ProgramError> {
    if !account.is_owned_by(program) {
        return Err(UnliqError::InvalidAccountOwner.into());
    }
    Ok(())
}

/** Phoenix trader account of `owner`'s subaccount (0 is the cross account). */
pub fn phoenix_trader_address(owner: &Pubkey, subaccount: u8) -> Pubkey {
    find_program_address(&[PHOENIX_TRADER_SEED, owner.as_ref(), &[0u8, subaccount]], &PHOENIX_PROGRAM_ID).0
}

/** Addresses Phoenix publishes in its global configuration account. */
pub struct PhoenixGlobal {
    pub canonical_mint: Pubkey,
    pub global_vault: Pubkey,
    pub perp_asset_map: Pubkey,
}

pub fn phoenix_global(account: &AccountInfo) -> Result<PhoenixGlobal, ProgramError> {
    require_key(account, &PHOENIX_GLOBAL_CONFIG)?;
    require_owner(account, &PHOENIX_PROGRAM_ID)?;
    let data = account.try_borrow_data()?;
    Ok(PhoenixGlobal {
        canonical_mint: read_pubkey(&data, PHOENIX_GLOBAL_CANONICAL_MINT_OFFSET)?,
        global_vault: read_pubkey(&data, PHOENIX_GLOBAL_VAULT_OFFSET)?,
        perp_asset_map: read_pubkey(&data, PHOENIX_GLOBAL_PERP_ASSET_MAP_OFFSET)?,
    })
}

/** Mints in Ember's state: the USDC it takes in (its input mint) and Phoenix's collateral token it pays out (its output mint). */
pub struct EmberState {
    pub usdc_mint: Pubkey,
    pub canonical_mint: Pubkey,
}

pub fn ember_state(account: &AccountInfo) -> Result<EmberState, ProgramError> {
    require_key(account, &EMBER_STATE)?;
    require_owner(account, &EMBER_PROGRAM_ID)?;
    let data = account.try_borrow_data()?;
    Ok(EmberState {
        usdc_mint: read_pubkey(&data, EMBER_USDC_MINT_OFFSET)?,
        canonical_mint: read_pubkey(&data, EMBER_CANONICAL_MINT_OFFSET)?,
    })
}

/** Jupiter Lend `Lending` account for one asset. */
pub struct Lending {
    pub mint: Pubkey,
    pub f_token_mint: Pubkey,
    pub token_exchange_price: u64,
}

pub fn lending(account: &AccountInfo) -> Result<Lending, ProgramError> {
    require_owner(account, &JUPITER_LEND_PROGRAM_ID)?;
    let data = account.try_borrow_data()?;
    if data.len() < LENDING_MIN_LEN || data[..8] != LENDING_DISCRIMINATOR {
        return Err(UnliqError::InvalidAccountData.into());
    }
    Ok(Lending {
        mint: read_pubkey(&data, LENDING_MINT_OFFSET)?,
        f_token_mint: read_pubkey(&data, LENDING_F_TOKEN_MINT_OFFSET)?,
        token_exchange_price: read_u64(&data, LENDING_EXCHANGE_PRICE_OFFSET)?,
    })
}

/** Balance of an SPL token account after checking its address, mint and token-program owner. */
pub fn token_balance(account: &AccountInfo, expected_address: &Pubkey, expected_mint: &Pubkey) -> Result<u64, ProgramError> {
    require_key(account, expected_address)?;
    let token = TokenAccount::from_account_info(account)?;
    if token.mint() != expected_mint {
        return Err(UnliqError::MintMismatch.into());
    }
    Ok(token.amount())
}

/** The SPL associated token account address of `wallet` for `mint`. */
pub fn associated_token_address(wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
    find_program_address(&[wallet.as_ref(), TOKEN_PROGRAM_ID.as_ref(), mint.as_ref()], &ASSOCIATED_TOKEN_PROGRAM_ID).0
}

/** Checks that `liquidity` is Jupiter's liquidity PDA, whose USDC associated token account is Jupiter Lend's vault. */
fn require_jupiter_liquidity(liquidity: &AccountInfo) -> Result<(), ProgramError> {
    require_key(liquidity, &find_program_address(&[JUPITER_LIQUIDITY_SEED], &JUPITER_LIQUIDITY_PROGRAM_ID).0)
}

/** USDC in Jupiter Lend's vault right now, after checking that `vault` is the liquidity PDA's USDC associated token account. */
pub fn jupiter_vault_balance(vault: &AccountInfo, liquidity: &AccountInfo, usdc_mint: &Pubkey) -> Result<u64, ProgramError> {
    require_jupiter_liquidity(liquidity)?;
    token_balance(vault, &associated_token_address(liquidity.key(), usdc_mint), usdc_mint)
}

/** Most USDC Jupiter lets the Jupiter Lend USDC market withdraw now: its supply above the withdrawal limit, in raw supply units
(never above the supply's USDC value). Zero while Liquidity is locked down, the market is paused, or the position has an unexpected
size; a position of another market or mint is the wrong account, refused as `InvalidAccountAddress`. */
pub fn jupiter_withdrawable(liquidity: &AccountInfo, supply_position: &AccountInfo, lending: &Pubkey, usdc_mint: &Pubkey) -> Result<u64, ProgramError> {
    require_jupiter_liquidity(liquidity)?;
    require_owner(supply_position, &JUPITER_LIQUIDITY_PROGRAM_ID)?;
    let position = supply_position.try_borrow_data()?;
    if position.len() != SUPPLY_POSITION_LEN {
        return Ok(0);
    }
    if read_pubkey(&position, SUPPLY_POSITION_PROTOCOL_OFFSET)? != *lending || read_pubkey(&position, SUPPLY_POSITION_MINT_OFFSET)? != *usdc_mint {
        return Err(UnliqError::InvalidAccountAddress.into());
    }
    let supply = read_u64(&position, SUPPLY_POSITION_AMOUNT_OFFSET)?;
    let limit = read_u64(&position, SUPPLY_POSITION_LIMIT_OFFSET)?;
    drop(position);
    Ok(if jupiter_paused(liquidity, supply_position)? { 0 } else { supply.saturating_sub(limit) })
}

/** Whether Jupiter refuses to move the Lend USDC market's money now: Liquidity is locked down, the market's supply position is
paused, or that position has an unexpected size. */
pub fn jupiter_paused(liquidity: &AccountInfo, supply_position: &AccountInfo) -> Result<bool, ProgramError> {
    require_jupiter_liquidity(liquidity)?;
    require_owner(supply_position, &JUPITER_LIQUIDITY_PROGRAM_ID)?;
    let position = supply_position.try_borrow_data()?;
    if position.len() != SUPPLY_POSITION_LEN {
        return Ok(true);
    }
    let locked_down = read_byte(&liquidity.try_borrow_data()?, LIQUIDITY_STATUS_OFFSET)? != 0;
    Ok(locked_down || read_byte(&position, SUPPLY_POSITION_STATUS_OFFSET)? != 0)
}

/** Whether a USDC transfer into `account` would succeed: an initialised, unfrozen SPL account of `mint`. Never errors, so a
frozen or closed treasury or window keeper account makes callers owe, waive or redirect the payment instead of failing. */
pub fn accepts_transfer(account: &AccountInfo, mint: &Pubkey) -> bool {
    if !account.is_owned_by(&TOKEN_PROGRAM_ID) {
        return false;
    }
    let Ok(data) = account.try_borrow_data() else {
        return false;
    };
    data.len() == TokenAccount::LEN && data[..32] == mint[..] && data[TOKEN_ACCOUNT_STATE_OFFSET] == TOKEN_ACCOUNT_INITIALIZED
}

/** Balance of a token account of `mint` held by `owner`. */
pub fn owned_balance(account: &AccountInfo, owner: &Pubkey, mint: &Pubkey) -> Result<u64, ProgramError> {
    require_token_owner(account, owner, mint)?;
    Ok(TokenAccount::from_account_info(account)?.amount())
}

/** Checks a token account is an SPL account of `mint` held by `owner`. */
pub fn require_token_owner(account: &AccountInfo, owner: &Pubkey, mint: &Pubkey) -> Result<(), ProgramError> {
    if token_owner(account, mint)? != *owner {
        return Err(UnliqError::InvalidAccountOwner.into());
    }
    Ok(())
}

/** Checks a token account is an SPL account of `mint`; returns its owner. */
pub fn token_owner(account: &AccountInfo, mint: &Pubkey) -> Result<Pubkey, ProgramError> {
    require_owner(account, &TOKEN_PROGRAM_ID)?;
    let token = TokenAccount::from_account_info(account)?;
    if token.mint() != mint {
        return Err(UnliqError::MintMismatch.into());
    }
    Ok(*token.owner())
}

/** Market parameters Unliq reads for one perp asset. */
pub struct AssetParams {
    pub tick_size: u64,
    pub base_lot_decimals: i8,
    /** Commodity market closed. */
    pub after_hours: bool,
    /** Commodity market in its reopening session. */
    pub reopen: bool,
    pub last_known_index_ticks: Option<u64>,
    pub after_hours_radius_bps: u64,
    pub max_funding_per_lot: u64,
    pub liquidation_tolerance_bps: u64,
    /** Maximum leverage Phoenix allows for the position's size. */
    pub max_leverage: u64,
}

/** Maximum leverage of the first tier covering `position_lots`; past every tier, the smallest leverage any tier allows (1 if
none is set). */
fn leverage_for_size(metadata: &PerpAssetMetadata, position_lots: u64) -> u64 {
    let tiers = &metadata.risk_params().leverage_tiers;
    for tier in tiers {
        let leverage = tier.max_leverage.as_inner();
        if leverage == 0 {
            break;
        }
        if position_lots <= tier.upper_bound_size.as_inner() {
            return leverage;
        }
    }
    tiers.iter().map(|tier| tier.max_leverage.as_inner()).filter(|leverage| *leverage > 0).min().unwrap_or(1)
}

/** Looks up an asset in Phoenix's PerpAssetMap. The caller passes the map account `Venue::validate` already bound to the
address Phoenix's global config names. */
pub fn asset_params(perp_asset_map: &AccountInfo, asset_id: u32, position_lots: u64) -> Result<AssetParams, ProgramError> {
    require_owner(perp_asset_map, &PHOENIX_PROGRAM_ID)?;
    let data = perp_asset_map.try_borrow_data()?;
    let map = PerpAssetMap::try_from_account_bytes(&data).map_err(|_| UnliqError::InvalidAccountData)?;
    for entry in map.iter() {
        let entry = entry.map_err(|_| UnliqError::InvalidAccountData)?;
        let metadata = entry.metadata;
        let market = metadata.static_market_params();
        if market.asset_id() != asset_id {
            continue;
        }
        let flags = metadata.asset_flags();
        let risk = metadata.risk_params();
        return Ok(AssetParams {
            tick_size: market.tick_size.as_inner(),
            base_lot_decimals: market.base_lot_decimals,
            after_hours: flags.is_commodities_after_hours,
            reopen: flags.is_commodities_reopen,
            last_known_index_ticks: metadata.last_known_index_price().map(|ticks| ticks.as_inner()),
            after_hours_radius_bps: metadata.commodities_after_hours_radius_bps().as_inner(),
            max_funding_per_lot: metadata.funding_accumulator().max_funding_rate.as_inner().unsigned_abs(),
            liquidation_tolerance_bps: risk.liquidation_margin_tolerance_bps as u64,
            max_leverage: leverage_for_size(&metadata, position_lots),
        });
    }
    Err(UnliqError::AssetNotHeld.into())
}

/** Price fields of a Pyth Solana receiver `PriceUpdateV2` account. */
pub struct PythPrice {
    pub price: i64,
    pub exponent: i32,
    pub publish_time: i64,
}

/** Reads a `PriceUpdateV2`. Verification level 0 (partial) carries a one-byte signature count after its tag; level 1 (full)
does not, so the message starts one byte later for partial updates. */
pub fn pyth_price(account: &AccountInfo, expected: &Pubkey) -> Result<PythPrice, ProgramError> {
    require_key(account, expected)?;
    require_owner(account, &PYTH_RECEIVER_PROGRAM_ID)?;
    let data = account.try_borrow_data()?;
    if data.len() < 8 || data[..8] != PRICE_UPDATE_V2_DISCRIMINATOR {
        return Err(UnliqError::InvalidAccountData.into());
    }
    let message_offset = match data.get(PYTH_LEVEL_OFFSET) {
        Some(0) => PYTH_LEVEL_OFFSET + 2,
        Some(1) => PYTH_LEVEL_OFFSET + 1,
        _ => return Err(UnliqError::InvalidAccountData.into()),
    };
    let price_offset = message_offset + 32;
    let exponent_bytes: [u8; 4] = data
        .get(price_offset + PYTH_EXPONENT_FROM_PRICE..price_offset + PYTH_EXPONENT_FROM_PRICE + 4)
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or(UnliqError::InvalidAccountData)?;
    Ok(PythPrice {
        price: read_i64(&data, price_offset)?,
        exponent: i32::from_le_bytes(exponent_bytes),
        publish_time: read_i64(&data, price_offset + PYTH_PUBLISH_TIME_FROM_PRICE)?,
    })
}

/** Checks that `program_data` is this program's `ProgramData` account and that `authority` is the upgrade authority it
records. */
pub fn require_upgrade_authority(program_id: &Pubkey, program_data: &AccountInfo, authority: &AccountInfo) -> Result<(), ProgramError> {
    let (expected_program_data, _) = find_program_address(&[program_id.as_ref()], &BPF_LOADER_UPGRADEABLE_ID);
    require_key(program_data, &expected_program_data)?;
    require_owner(program_data, &BPF_LOADER_UPGRADEABLE_ID)?;
    if !authority.is_signer() || upgrade_authority(program_data)? != Some(*authority.key()) {
        return Err(UnliqError::NotUpgradeAuthority.into());
    }
    Ok(())
}

/** Upgrade authority recorded in a BPF upgradeable loader `ProgramData` account, if any. */
fn upgrade_authority(program_data: &AccountInfo) -> Result<Option<Pubkey>, ProgramError> {
    let data = program_data.try_borrow_data()?;
    if data.len() < PROGRAM_DATA_MIN_LEN || data[..4] != PROGRAM_DATA_TAG.to_le_bytes() {
        return Err(UnliqError::InvalidAccountData.into());
    }
    match data[PROGRAM_DATA_AUTHORITY_FLAG_OFFSET] {
        0 => Ok(None),
        1 => Ok(Some(read_pubkey(&data, PROGRAM_DATA_AUTHORITY_OFFSET)?)),
        _ => Err(UnliqError::InvalidAccountData.into()),
    }
}
