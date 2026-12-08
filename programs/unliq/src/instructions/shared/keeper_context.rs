/*! Accounts every keeper-driven instruction shares, validated against the ledger and unit, and the funding helpers rescues
and locks use. */

use phoenix_rise::ix::hawkeye::{ViewAssetReturn, ViewMarginReturn};
use pinocchio::account_info::{AccountInfo, Ref, RefMut};
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::accounting::{Reserve, lend_withdrawable, read_reserve};
use crate::constants::{CROSS_POST_SCORE, TOKEN_PROGRAM_ID};
use crate::cpi::{DelegatedTrader, Ember, JupiterLend, Venue};
use crate::error::UnliqError;
use crate::external::{self, require_key, require_program};
use crate::math;
use crate::parse::{AccountCursor, Reader};
use crate::state::{Ledger, Unit, load, load_mut};

/** Score of a Hawkeye margin view. */
pub fn margin_score(view: &ViewMarginReturn) -> u64 {
    math::score(view.maintenance_margin_quote_lots, view.effective_collateral_quote_lots)
}

/** One position of a protected subaccount. */
pub struct HeldAsset {
    pub view: ViewAssetReturn,
    pub params: external::AssetParams,
}

/** The ledger, unit and trader accounts every keeper instruction starts from, plus the keeper's tip account. */
struct UnitAccounts<'a> {
    ledger: &'a AccountInfo,
    unit: &'a AccountInfo,
    trader: &'a AccountInfo,
    keeper_usdc: &'a AccountInfo,
}

impl UnitAccounts<'_> {
    /** Checks the unit belongs to the ledger and its owner and the trader is the unit's, then runs `ledger_checks` against the
    same loaded ledger. `keeper_usdc` only receives tips, so it may be any account except the guard's own USDC account. */
    fn bind(&self, program_id: &Pubkey, ledger_checks: impl FnOnce(&Ledger) -> Result<(), ProgramError>) -> Result<(), ProgramError> {
        let ledger = load::<Ledger>(self.ledger, program_id)?;
        let unit = load::<Unit>(self.unit, program_id)?;
        if unit.ledger != *self.ledger.key() || unit.owner != ledger.owner {
            return Err(UnliqError::UnitLedgerMismatch.into());
        }
        if *self.keeper_usdc.key() == ledger.guard_usdc {
            return Err(UnliqError::InvalidAccountAddress.into());
        }
        require_key(self.trader, &unit.trader)?;
        ledger_checks(&ledger)
    }
}

/** Checks the Phoenix and Hawkeye accounts against the PerpAssetMap Phoenix's global config names; returns that config. */
fn validate_venue(venue: &Venue) -> Result<external::PhoenixGlobal, ProgramError> {
    let global = external::phoenix_global(venue.global_config)?;
    venue.validate(&global.perp_asset_map)?;
    Ok(global)
}

/** Accounts every money-moving keeper instruction shares (arm, rescue, sweep, lock), validated against the ledger and unit. */
pub struct KeeperContext<'a> {
    pub keeper_usdc: &'a AccountInfo,
    pub ledger_account: &'a AccountInfo,
    pub unit_account: &'a AccountInfo,
    pub guard: &'a AccountInfo,
    pub guard_usdc: &'a AccountInfo,
    pub guard_canonical: &'a AccountInfo,
    pub trader: &'a AccountInfo,
    pub cross_trader: &'a AccountInfo,
    pub permission: &'a AccountInfo,
    pub global_vault: &'a AccountInfo,
    pub token_program: &'a AccountInfo,
    pub ember: Ember<'a>,
    pub venue: Venue<'a>,
    pub jupiter: JupiterLend<'a>,
}

impl<'a> KeeperContext<'a> {
    /** Reads the fixed prefix, then `extras` instruction-specific accounts, then the Phoenix arenas, and validates them. */
    pub fn parse(program_id: &Pubkey, accounts: &'a [AccountInfo], reader: &mut Reader, extras: usize) -> Result<(Self, &'a [AccountInfo]), ProgramError> {
        let (global_trader_index_count, active_trader_buffer_count) = reader.arena_counts()?;
        let mut cursor = AccountCursor::new(accounts);
        cursor.signer()?;
        let keeper_usdc = cursor.next()?;
        let ledger_account = cursor.next()?;
        let unit_account = cursor.next()?;
        let guard = cursor.next()?;
        let guard_usdc = cursor.next()?;
        let guard_canonical = cursor.next()?;
        let trader = cursor.next()?;
        let cross_trader = cursor.next()?;
        let permission = cursor.next()?;
        let global_vault = cursor.next()?;
        let usdc_mint = cursor.next()?;
        let canonical_mint = cursor.next()?;
        let token_program = cursor.next()?;
        let ember = Ember::parse(&mut cursor, usdc_mint, canonical_mint)?;
        let hawkeye = cursor.next()?;
        let phoenix = cursor.next()?;
        let log_authority = cursor.next()?;
        let global_config = cursor.next()?;
        let perp_asset_map = cursor.next()?;
        let jupiter = JupiterLend::parse(&mut cursor)?;
        let extra_accounts = cursor.slice(extras)?;
        let global_trader_index = cursor.slice(global_trader_index_count)?;
        let active_trader_buffer = cursor.slice(active_trader_buffer_count)?;
        cursor.finish()?;

        let venue = Venue { hawkeye, phoenix, log_authority, global_config, perp_asset_map, global_trader_index, active_trader_buffer };
        let context = Self { keeper_usdc, ledger_account, unit_account, guard, guard_usdc, guard_canonical, trader, cross_trader, permission, global_vault, token_program, ember, venue, jupiter };
        context.validate(program_id)?;
        Ok((context, extra_accounts))
    }

    /** Checks the accounts against the ledger and unit, and the token, Phoenix and Ember accounts against those programs' own. */
    fn validate(&self, program_id: &Pubkey) -> Result<(), ProgramError> {
        let unit_accounts = UnitAccounts { ledger: self.ledger_account, unit: self.unit_account, trader: self.trader, keeper_usdc: self.keeper_usdc };
        unit_accounts.bind(program_id, |ledger| {
            require_key(self.guard, &ledger.guard)?;
            require_key(self.guard_usdc, &ledger.guard_usdc)?;
            require_key(self.guard_canonical, &ledger.guard_canonical)?;
            require_key(self.cross_trader, &ledger.cross_trader)?;
            require_key(self.permission, &ledger.permission)?;
            require_key(self.ember.usdc_mint, &ledger.usdc_mint)?;
            require_key(self.ember.canonical_mint, &ledger.canonical_mint)
        })?;
        require_program(self.token_program, &TOKEN_PROGRAM_ID)?;
        let global = validate_venue(&self.venue)?;
        require_key(self.global_vault, &global.global_vault)?;
        self.ember.validate()
    }

    pub fn ledger(&self, program_id: &Pubkey) -> Result<RefMut<'a, Ledger>, ProgramError> {
        load_mut::<Ledger>(self.ledger_account, program_id)
    }

    pub fn unit(&self, program_id: &Pubkey) -> Result<RefMut<'a, Unit>, ProgramError> {
        load_mut::<Unit>(self.unit_account, program_id)
    }

    pub fn reserve(&self, ledger: &Ledger) -> Result<Reserve, ProgramError> {
        read_reserve(ledger, self.guard_usdc, self.jupiter.guard_jl, self.jupiter.lending)
    }

    /** The guard acting on the unit's trader account through the owner's Phoenix permission. */
    pub fn delegated(&self) -> DelegatedTrader<'a> {
        DelegatedTrader { guard: self.guard, permission: self.permission, trader: self.trader }
    }

    /** USDC that can move from the cross account into an isolated child without pushing the cross score past
    `CROSS_POST_SCORE`: money Unliq put there (`on_venue`) plus whatever the owner's cross allowance still permits. */
    fn cross_available(&self, ledger: &Ledger, unit: &Unit) -> Result<u64, ProgramError> {
        let usable = ledger.on_venue.saturating_add(ledger.cross_allowance.saturating_sub(ledger.cross_in_use));
        if unit.subaccount == 0 || usable == 0 {
            return Ok(0);
        }
        let cross = self.venue.view_margin(self.cross_trader)?;
        let spare = math::cross_spare(
            cross.maintenance_margin_quote_lots,
            cross.effective_collateral_quote_lots,
            cross.withdrawable_collateral_quote_lots,
            CROSS_POST_SCORE,
        );
        Ok(spare.min(usable))
    }

    /** Money available to a rescue or lock right now, by source. Jupiter Lend counts only what Jupiter will pay out now, so a
    liquidity crunch, a lockdown or a pause shrinks the rescue instead of making the Lend withdrawal (and the rescue) fail. */
    pub fn funding(&self, ledger: &Ledger, unit: &Unit, reserve: &Reserve) -> Result<Funding, ProgramError> {
        Ok(Funding {
            cross: self.cross_available(ledger, unit)?,
            instant: reserve.instant,
            lend: lend_withdrawable(ledger, &self.jupiter, reserve)?,
        })
    }

    /** Funds `amount` into the unit's subaccount: cross money, then the instant tier, then a Jupiter Lend withdrawal, wrapping
    USDC through Ember before Phoenix's delegated deposit. Cross money beyond what Unliq put there is the owner's allowance and
    is recorded against this unit. Returns (from_cross, from_instant, from_lend). */
    pub fn fund(&self, ledger: &mut Ledger, unit: &mut Unit, funding: &Funding, amount: u64, signer: &[Signer]) -> Result<(u64, u64, u64), ProgramError> {
        let from_cross = amount.min(funding.cross);
        let remainder = amount - from_cross;
        let from_instant = remainder.min(funding.instant);
        let from_lend = remainder - from_instant;
        if from_lend > funding.lend {
            return Err(UnliqError::InsufficientReserve.into());
        }
        if from_cross > 0 {
            self.venue.transfer_collateral(self.guard, self.cross_trader, self.trader, self.permission, from_cross, signer)?;
            let from_on_venue = from_cross.min(ledger.on_venue);
            ledger.on_venue -= from_on_venue;
            let from_allowance = from_cross - from_on_venue;
            ledger.cross_in_use = ledger.cross_in_use.checked_add(from_allowance).ok_or(UnliqError::MathOverflow)?;
            unit.allowance_in_use = unit.allowance_in_use.checked_add(from_allowance).ok_or(UnliqError::MathOverflow)?;
        }
        if from_lend > 0 {
            self.jupiter.withdraw(self.guard, self.guard_usdc, self.ember.usdc_mint, self.token_program, from_lend, signer)?;
        }
        let wrapped = from_instant.checked_add(from_lend).ok_or(UnliqError::MathOverflow)?;
        if wrapped > 0 {
            self.ember.wrap_usdc(self.guard, self.guard_usdc, self.guard_canonical, self.token_program, wrapped, signer)?;
            self.venue.deposit_funds(&self.delegated(), self.guard_canonical, self.global_vault, self.token_program, wrapped, signer)?;
        }
        Ok((from_cross, from_instant, from_lend))
    }

    /** Every position the subaccount holds, each confirmed by Hawkeye and described by Phoenix's PerpAssetMap. */
    pub fn held_assets(&self, position_count: u16, asset_ids: &[u32]) -> Result<Vec<HeldAsset>, ProgramError> {
        held_assets(&self.venue, self.trader, position_count, asset_ids)
    }

    /** Money a unit may draw right now: its cap headroom, limited by the available funding minus other units' unused pins and
    by what the owner's weekly limit still allows. */
    pub fn drawable(&self, ledger: &Ledger, unit: &Unit, funding: &Funding, now: i64) -> u64 {
        let others_unused = ledger.unused_pins_total.saturating_sub(unit.unused_pin());
        math::drawable(unit.cap, unit.drawn, funding.total(), others_unused).min(ledger.weekly_headroom(now))
    }
}

/** Views each named asset through Hawkeye. The ids must match Hawkeye's position count (`AssetsIncomplete`) and each must hold a
position (`AssetNotHeld`); Hawkeye counts a resting order as a position, so a market holding only an order fails the second check. */
fn held_assets<'a>(venue: &Venue<'a>, trader: &'a AccountInfo, position_count: u16, asset_ids: &[u32]) -> Result<Vec<HeldAsset>, ProgramError> {
    if asset_ids.len() != position_count as usize {
        return Err(UnliqError::AssetsIncomplete.into());
    }
    let mut held = Vec::with_capacity(asset_ids.len());
    for asset_id in asset_ids {
        let view = venue.view_asset(trader, *asset_id)?;
        if view.base_lots == 0 {
            return Err(UnliqError::AssetNotHeld.into());
        }
        let params = external::asset_params(venue.perp_asset_map, *asset_id, view.base_lots.unsigned_abs())?;
        held.push(HeldAsset { view, params });
    }
    Ok(held)
}

/** The smaller account set `observe` needs: it reads margin and moves no money. */
pub struct ObserveContext<'a> {
    pub keeper_usdc: &'a AccountInfo,
    pub ledger_account: &'a AccountInfo,
    pub unit_account: &'a AccountInfo,
    pub trader: &'a AccountInfo,
    pub venue: Venue<'a>,
}

impl<'a> ObserveContext<'a> {
    /** Accounts: keeper (signer), keeper_usdc (a USDC token account), ledger, unit, trader, Hawkeye, Phoenix, log authority,
    global config, PerpAssetMap, then the arenas. Data: arena counts (u8, u8). */
    pub fn parse(program_id: &Pubkey, accounts: &'a [AccountInfo], reader: &mut Reader) -> Result<Self, ProgramError> {
        let (global_trader_index_count, active_trader_buffer_count) = reader.arena_counts()?;
        let mut cursor = AccountCursor::new(accounts);
        cursor.signer()?;
        let keeper_usdc = cursor.next()?;
        let ledger_account = cursor.next()?;
        let unit_account = cursor.next()?;
        let trader = cursor.next()?;
        let hawkeye = cursor.next()?;
        let phoenix = cursor.next()?;
        let log_authority = cursor.next()?;
        let global_config = cursor.next()?;
        let perp_asset_map = cursor.next()?;
        let global_trader_index = cursor.slice(global_trader_index_count)?;
        let active_trader_buffer = cursor.slice(active_trader_buffer_count)?;
        cursor.finish()?;

        let unit_accounts = UnitAccounts { ledger: ledger_account, unit: unit_account, trader, keeper_usdc };
        unit_accounts.bind(program_id, |ledger| external::token_owner(keeper_usdc, &ledger.usdc_mint).map(|_| ()))?;
        let venue = Venue { hawkeye, phoenix, log_authority, global_config, perp_asset_map, global_trader_index, active_trader_buffer };
        validate_venue(&venue)?;
        Ok(Self { keeper_usdc, ledger_account, unit_account, trader, venue })
    }

    /** The ledger, read only: a sample writes nothing to it, so a caller may pass it read-only or writable. */
    pub fn ledger(&self, program_id: &Pubkey) -> Result<Ref<'a, Ledger>, ProgramError> {
        load::<Ledger>(self.ledger_account, program_id)
    }

    pub fn unit(&self, program_id: &Pubkey) -> Result<RefMut<'a, Unit>, ProgramError> {
        load_mut::<Unit>(self.unit_account, program_id)
    }

    pub fn held_assets(&self, position_count: u16, asset_ids: &[u32]) -> Result<Vec<HeldAsset>, ProgramError> {
        held_assets(&self.venue, self.trader, position_count, asset_ids)
    }
}

/** Money a rescue or lock can use, by source, in the order `fund` spends it. */
pub struct Funding {
    pub cross: u64,
    pub instant: u64,
    pub lend: u64,
}

impl Funding {
    pub fn total(&self) -> u64 {
        self.cross.saturating_add(self.instant).saturating_add(self.lend)
    }
}
