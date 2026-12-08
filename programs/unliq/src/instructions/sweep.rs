/*! Returns rescued money to the cross account once passing samples span a full safe window, paying the tip to the keeper
that opened it; each sweep closes the window and stays below the owner's trigger. A closed position settles at once, its loss
counting against the weekly limit; a cross-account unit settles only that way. */

use phoenix_rise::ix::hawkeye::ViewMarginReturn;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;

use super::shared::accounting::{drawn_cross_unit, pay_tip, record_return, set_drawn};
use super::shared::guard::guard_signer;
use super::shared::keeper_context::{KeeperContext, margin_score};
use crate::constants::{PYTH_MAX_AGE_SECS, SAMPLE_GAP_LIMIT_SECS, SWEEP_MORE_WITHDRAWABLE, SWEEP_MOVE_TOLERANCE, TIP_BASE};
use crate::cpi::token_transfer;
use crate::error::UnliqError;
use crate::events::{EVENT_LOSS, EVENT_SWEEP, Event, emit};
use crate::external::{self, require_key};
use crate::math;
use crate::parse::Reader;
use crate::state::{Config, Ledger, Unit, load};

/** Accounts: keeper prefix, extras [config, treasury_usdc (writable), pyth_price (used only when the unit has a feed),
window_keeper_usdc (writable; the unit's recorded window keeper, used only by a window sweep), cross_unit (writable; the
owner's subaccount-0 unit address, existing or not)], arenas. Data: arena counts (u8, u8), target_leverage_bps u64. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let (context, extras) = KeeperContext::parse(program_id, accounts, reader, 5)?;
    let target_leverage_bps = reader.u64()?;
    reader.finish()?;
    let (config, treasury_usdc, pyth_account, window_keeper_usdc) = (&extras[0], &extras[1], &extras[2], &extras[3]);
    require_key(treasury_usdc, &load::<Config>(config, program_id)?.treasury_usdc)?;

    let mut ledger = context.ledger(program_id)?;
    let mut unit = context.unit(program_id)?;
    let mut cross_unit = drawn_cross_unit(&extras[4], &ledger.owner, Some(context.unit_account), program_id)?;
    let now = Clock::get()?.unix_timestamp;
    if unit.drawn == 0 {
        return Err(UnliqError::NothingOutstanding.into());
    }
    guard_signer!(ledger, signer);

    let current = context.venue.view_margin(context.trader)?;
    if current.position_count == 0 {
        let moved = settle_closed(&context, &mut ledger, &mut unit, treasury_usdc, &current, now, &signer)?;
        if let Some(cross) = cross_unit.as_mut() {
            cross.cross_money_moved_in(moved);
        }
        return Ok(());
    }
    if unit.subaccount == 0 {
        return Err(UnliqError::CrossUnitSettlesWhenClosed.into());
    }

    let window_complete = unit.window_start_ts != 0
        && unit.last_sample_ts - unit.window_start_ts >= ledger.sweep_window_secs as i64
        && now - unit.last_sample_ts <= SAMPLE_GAP_LIMIT_SECS;
    if !window_complete {
        return Err(UnliqError::SweepWindowIncomplete.into());
    }
    require_key(window_keeper_usdc, &unit.window_keeper_usdc)?;
    let tip_account = if external::accepts_transfer(window_keeper_usdc, &ledger.usdc_mint) { window_keeper_usdc } else { context.keeper_usdc };
    if pyth_vetoes(&context, &unit, pyth_account, now)? {
        return Err(UnliqError::SweepDeferredByPyth.into());
    }

    context.venue.withdraw_to_target_leverage(context.guard, context.trader, context.cross_trader, context.permission, target_leverage_bps, &signer)?;
    let after = context.venue.view_margin(context.trader)?;
    let moved = current.collateral_quote_lots.saturating_sub(after.collateral_quote_lots).max(0) as u64;
    if moved == 0 {
        return Err(UnliqError::SweepMovedNothing.into());
    }
    if moved > unit.drawn.saturating_add(SWEEP_MOVE_TOLERANCE) {
        return Err(UnliqError::SweepMovedTooMuch.into());
    }
    if let Some(cross) = cross_unit.as_mut() {
        cross.cross_money_moved_in(moved);
    }
    let score_after = margin_score(&after);
    let trigger = ledger.effective_trigger(after.maintenance_margin_quote_lots, after.cancel_margin_quote_lots);
    let (post_limit, full_floor) = math::sweep_limits(trigger);
    if score_after > post_limit {
        return Err(UnliqError::SweepLeftScoreHigh.into());
    }
    let freed = moved.min(unit.drawn);
    let more_withdrawable = after.withdrawable_collateral_quote_lots >= SWEEP_MORE_WITHDRAWABLE;
    if freed < unit.drawn && more_withdrawable && score_after < full_floor {
        return Err(UnliqError::SweepNotFull.into());
    }

    let unliq_back = record_return(&mut ledger, &mut unit, freed, freed)?;
    let drawn = unit.drawn - freed;
    set_drawn(&mut ledger, &mut unit, drawn)?;
    unit.reset_window();
    let fee = charge_save_fee(&mut ledger, &context, treasury_usdc, unliq_back, &signer)?;
    let tip = pay_tip(&mut ledger, context.guard, context.guard_usdc, tip_account, TIP_BASE, &signer)?;

    emit(&Event {
        owner: ledger.owner,
        amount: moved,
        secondary: freed,
        tertiary: fee,
        tip,
        score_before: margin_score(&current),
        score_after,
        subaccount: unit.subaccount,
        kind: EVENT_SWEEP,
        ..Event::default()
    });
    Ok(())
}

/** Settles a unit whose position is closed: moves an isolated account's whole collateral to cross (Hawkeye counts a resting order
as a position, so no order holds any of it), counts as Unliq's only collateral above the owner's own from before the first draw, books
the rest as a loss for the weekly limit, and charges the save fee on the Unliq money back. Returns the collateral moved to cross. */
fn settle_closed(context: &KeeperContext, ledger: &mut Ledger, unit: &mut Unit, treasury_usdc: &AccountInfo, current: &ViewMarginReturn, now: i64, signer: &[Signer]) -> Result<u64, ProgramError> {
    let collateral = current.collateral_quote_lots;
    let idle = collateral.max(0) as u64;
    let moved = if unit.subaccount != 0 && idle > 0 {
        context.venue.transfer_collateral(context.guard, context.trader, context.cross_trader, context.permission, idle, signer)?;
        idle
    } else {
        0
    };
    let freed = unit.drawn;
    let back_in_cross = freed.min(collateral.max(0).saturating_sub(unit.collateral_before).max(0) as u64);
    let lost = freed - back_in_cross;
    let unliq_back = record_return(ledger, unit, freed, back_in_cross)?;
    set_drawn(ledger, unit, 0)?;
    ledger.record_loss(now, lost);
    unit.reset_window();
    let fee = charge_save_fee(ledger, context, treasury_usdc, unliq_back, signer)?;
    let tip = pay_tip(ledger, context.guard, context.guard_usdc, context.keeper_usdc, TIP_BASE, signer)?;
    emit(&Event {
        owner: ledger.owner,
        amount: moved,
        secondary: freed,
        tertiary: fee,
        tip,
        score_before: margin_score(current),
        subaccount: unit.subaccount,
        kind: EVENT_SWEEP,
        ..Event::default()
    });
    if lost > 0 {
        emit(&Event { owner: ledger.owner, amount: lost, secondary: freed, subaccount: unit.subaccount, kind: EVENT_LOSS, ..Event::default() });
    }
    Ok(moved)
}

/** A fresh Pyth price that disagrees with Phoenix's mark in the position's favour defers the sweep; a stale price does not. */
fn pyth_vetoes(context: &KeeperContext, unit: &Unit, pyth_account: &AccountInfo, now: i64) -> Result<bool, ProgramError> {
    if unit.pyth_feed == [0u8; 32] {
        return Ok(false);
    }
    let pyth = external::pyth_price(pyth_account, &unit.pyth_feed)?;
    if now.saturating_sub(pyth.publish_time) > PYTH_MAX_AGE_SECS {
        return Ok(false);
    }
    let view = context.venue.view_asset(context.trader, unit.pyth_asset_id)?;
    if view.base_lots == 0 {
        return Ok(false);
    }
    let params = external::asset_params(context.venue.perp_asset_map, unit.pyth_asset_id, view.base_lots.unsigned_abs())?;
    Ok(math::pyth_vetoes_sweep(view.base_lots > 0, view.mark_price_ticks, params.tick_size, params.base_lot_decimals, pyth.price, pyth.exponent))
}

/** Charges the save fee on Unliq's money that came back: paid from the instant tier when that tier covers it and the treasury
can receive it, otherwise added to `fees_owed` for a later deposit, withdrawal or ledger close. Returns the fee. */
fn charge_save_fee(ledger: &mut Ledger, context: &KeeperContext, treasury_usdc: &AccountInfo, base: u64, signer: &[Signer]) -> Result<u64, ProgramError> {
    let fee = math::save_fee(base);
    if fee == 0 {
        return Ok(0);
    }
    let reserve = context.reserve(ledger)?;
    if reserve.instant >= fee && external::accepts_transfer(treasury_usdc, &ledger.usdc_mint) {
        token_transfer(context.guard_usdc, treasury_usdc, context.guard, fee, signer)?;
    } else {
        ledger.fees_owed = ledger.fees_owed.checked_add(fee).ok_or(UnliqError::MathOverflow)?;
    }
    Ok(fee)
}
