/*! Reserve and ledger bookkeeping shared by the owner and keeper instructions. */

use pinocchio::account_info::{AccountInfo, RefMut};
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};

use crate::constants::{BPS, UNIT_SEED};
use crate::cpi::{JupiterLend, token_transfer};
use crate::error::UnliqError;
use crate::external::{self, accepts_transfer, require_key};
use crate::math;
use crate::state::{Ledger, Unit, load_mut};

/** Live reserve balances: the instant tier (guard USDC minus escrow and owed fees) and the Lend tier at Jupiter's stored
price. */
pub struct Reserve {
    pub guard_usdc_balance: u64,
    pub instant: u64,
    pub lend: u64,
}

impl Reserve {
    pub fn value(&self) -> u64 {
        self.instant.saturating_add(self.lend)
    }

    /** Guard USDC above the tip escrow, the money owed fees may be paid from. */
    pub fn idle_usdc(&self, ledger: &Ledger) -> u64 {
        self.guard_usdc_balance.saturating_sub(ledger.escrow)
    }
}

pub fn read_reserve(ledger: &Ledger, guard_usdc: &AccountInfo, guard_jl: &AccountInfo, lending_account: &AccountInfo) -> Result<Reserve, ProgramError> {
    require_key(lending_account, &ledger.lending)?;
    let lending = external::lending(lending_account)?;
    if lending.f_token_mint != ledger.f_token_mint || lending.mint != ledger.usdc_mint {
        return Err(UnliqError::MintMismatch.into());
    }
    let guard_usdc_balance = external::token_balance(guard_usdc, &ledger.guard_usdc, &ledger.usdc_mint)?;
    let shares = external::token_balance(guard_jl, &ledger.guard_jl, &ledger.f_token_mint)?;
    Ok(Reserve {
        guard_usdc_balance,
        instant: instant_balance(ledger, guard_usdc_balance),
        lend: math::lend_value(shares, lending.token_exchange_price),
    })
}

/** Guard USDC left for the instant tier once the tip escrow and owed fees are set aside. */
pub fn instant_balance(ledger: &Ledger, guard_usdc_balance: u64) -> u64 {
    guard_usdc_balance.saturating_sub(ledger.escrow).saturating_sub(ledger.fees_owed)
}

/** Value the yield fee measures gains against: the reserve plus Unliq money in the cross account and in positions, without
the owner's allowance money in positions. */
pub fn yield_fee_base(ledger: &Ledger, reserve_value: u64) -> u64 {
    reserve_value.saturating_add(ledger.on_venue).saturating_add(ledger.drawn_total).saturating_sub(ledger.cross_in_use)
}

/** Lend-tier money Jupiter will actually pay out now: the lent value, capped by the USDC in Jupiter's vault and by what
Jupiter lets the Jupiter Lend USDC market withdraw (zero while Jupiter is locked down or the market paused). */
pub fn lend_withdrawable(ledger: &Ledger, jupiter: &JupiterLend, reserve: &Reserve) -> Result<u64, ProgramError> {
    let vault = external::jupiter_vault_balance(jupiter.vault, jupiter.liquidity, &ledger.usdc_mint)?;
    let market_withdrawable = external::jupiter_withdrawable(jupiter.liquidity, jupiter.supply_position, &ledger.lending, &ledger.usdc_mint)?;
    Ok(reserve.lend.min(vault).min(market_withdrawable))
}

/** Sets a unit's drawn amount and keeps the ledger's drawn and unused-pin totals consistent. The unit's allowance money never
exceeds what it has drawn. */
pub fn set_drawn(ledger: &mut Ledger, unit: &mut Unit, drawn: u64) -> Result<(), ProgramError> {
    let unused_before = unit.unused_pin();
    ledger.drawn_total = ledger
        .drawn_total
        .checked_sub(unit.drawn)
        .ok_or(UnliqError::MathUnderflow)?
        .checked_add(drawn)
        .ok_or(UnliqError::MathOverflow)?;
    unit.drawn = drawn;
    if drawn == 0 {
        unit.collateral_before = 0;
    }
    replace_unused_pin(ledger, unused_before, unit.unused_pin())?;
    if unit.allowance_in_use > drawn {
        ledger.cross_in_use = ledger.cross_in_use.saturating_sub(unit.allowance_in_use - drawn);
        unit.allowance_in_use = drawn;
    }
    Ok(())
}

/** The owner's cross-account unit while it has money drawn. `account` must be its address (subaccount 0) whether or not it
exists, so no caller can skip its record; when it is `current_unit`, the instruction's own unit, it is not borrowed twice. */
pub fn drawn_cross_unit<'a>(account: &'a AccountInfo, owner: &Pubkey, current_unit: Option<&AccountInfo>, program_id: &Pubkey) -> Result<Option<RefMut<'a, Unit>>, ProgramError> {
    require_key(account, &find_program_address(&[UNIT_SEED, owner.as_ref(), &[0]], program_id).0)?;
    if current_unit.is_some_and(|unit| unit.key() == account.key()) || !account.is_owned_by(program_id) {
        return Ok(None);
    }
    let unit = load_mut::<Unit>(account, program_id)?;
    Ok((unit.drawn > 0).then_some(unit))
}

/** Sets a unit's pin and keeps the ledger's unused-pin total consistent. */
pub fn set_pin(ledger: &mut Ledger, unit: &mut Unit, pin: u64) -> Result<(), ProgramError> {
    let unused_before = unit.unused_pin();
    unit.pin = pin;
    replace_unused_pin(ledger, unused_before, unit.unused_pin())
}

fn replace_unused_pin(ledger: &mut Ledger, before: u64, after: u64) -> Result<(), ProgramError> {
    ledger.unused_pins_total = ledger
        .unused_pins_total
        .checked_sub(before)
        .ok_or(UnliqError::MathUnderflow)?
        .checked_add(after)
        .ok_or(UnliqError::MathOverflow)?;
    Ok(())
}

/** Sets a unit's armed need and keeps the ledger's armed total consistent. */
pub fn set_armed_need(ledger: &mut Ledger, unit: &mut Unit, need: u64) {
    ledger.armed_need_total = ledger.armed_need_total.saturating_sub(unit.armed_need).saturating_add(need);
    unit.armed_need = need;
}

/** Books `freed` drawn money of a settling unit, `back_in_cross` of it back in the cross account, counting the unit's allowance
money first. Unliq money back is on-venue; Unliq money lost leaves principal, so it never offsets later gains. Returns the
Unliq money back, the base of the save fee. */
pub fn record_return(ledger: &mut Ledger, unit: &mut Unit, freed: u64, back_in_cross: u64) -> Result<u64, ProgramError> {
    let allowance_back = freed.min(unit.allowance_in_use);
    unit.allowance_in_use -= allowance_back;
    ledger.cross_in_use = ledger.cross_in_use.checked_sub(allowance_back).ok_or(UnliqError::MathUnderflow)?;
    let unliq_back = back_in_cross.min(freed).saturating_sub(allowance_back);
    let unliq_lost = freed - allowance_back - unliq_back;
    ledger.on_venue = ledger.on_venue.checked_add(unliq_back).ok_or(UnliqError::MathOverflow)?;
    ledger.principal = ledger.principal.saturating_sub(unliq_lost);
    Ok(unliq_back)
}

/** Records `received` entering the reserve after `left_cross` left the cross account for it (0 for a deposit from the wallet).
What left the cross account, any Phoenix withdrawal fee included, first reduces what Unliq has there (`on_venue`); only what arrived
beyond that is new principal, so the yield fee never applies to the owner's own money and a fee never stays counted as Unliq's. */
pub fn credit_deposit(ledger: &mut Ledger, received: u64, left_cross: u64) -> Result<(), ProgramError> {
    let returned = left_cross.min(ledger.on_venue);
    ledger.on_venue -= returned;
    ledger.principal = ledger.principal.checked_add(received.saturating_sub(returned)).ok_or(UnliqError::MathOverflow)?;
    Ok(())
}

/** Part of `amount` new money to lend to Jupiter: the owner's lend share, capped at the instant tier so lending never spends
the tip escrow or money owed in fees. */
pub fn lend_share(ledger: &Ledger, amount: u64, reserve: &Reserve) -> u64 {
    ((amount as u128 * ledger.lend_share_bps as u128 / BPS as u128) as u64).min(reserve.instant)
}

/** Pays a keeper tip out of the owner's escrow, capped at what the escrow holds. Returns the amount paid. */
pub fn pay_tip(ledger: &mut Ledger, guard: &AccountInfo, guard_usdc: &AccountInfo, keeper_usdc: &AccountInfo, amount: u64, signer: &[Signer]) -> Result<u64, ProgramError> {
    let paid = amount.min(ledger.escrow);
    if paid > 0 {
        token_transfer(guard_usdc, keeper_usdc, guard, paid, signer)?;
        ledger.escrow = ledger.escrow.checked_sub(paid).ok_or(UnliqError::MathUnderflow)?;
    }
    Ok(paid)
}

/** Pays owed fees out of idle guard USDC (above the tip escrow) when the treasury accepts transfers. Returns the amount paid. */
pub fn settle_fees_owed(ledger: &mut Ledger, reserve: &Reserve, guard: &AccountInfo, guard_usdc: &AccountInfo, treasury_usdc: &AccountInfo, signer: &[Signer]) -> Result<u64, ProgramError> {
    let owed = ledger.fees_owed.min(reserve.idle_usdc(ledger));
    if owed == 0 || !accepts_transfer(treasury_usdc, &ledger.usdc_mint) {
        return Ok(0);
    }
    token_transfer(guard_usdc, treasury_usdc, guard, owed, signer)?;
    ledger.fees_owed = ledger.fees_owed.checked_sub(owed).ok_or(UnliqError::MathUnderflow)?;
    Ok(owed)
}
