/*! During a market's closed period, deposits enough that the account survives every leg at its band edge plus the owner's
`lock_hours` of maximum funding, within the cap and the weekly limit, in whole USDC. Locks share the rescue pacing gap, so a
drifting mark cannot buy a lock and a tip every few seconds; only a lock that reaches its required amount starts the gap. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;

use super::shared::accounting::{drawn_cross_unit, pay_tip, set_drawn};
use super::shared::guard::guard_signer;
use super::shared::keeper_context::{KeeperContext, margin_score};
use crate::constants::{BPS, BPS_PER_SCORE_POINT, LOCK_EXTRA_BAND_BPS, LOCK_TARGET_SCORE, PACING_BYPASS_SCORE, RESCUE_PACING_SECS, TIP_BASE};
use crate::error::UnliqError;
use crate::events::{EVENT_LOCK, Event, emit};
use crate::math::{self, LockLeg};
use crate::parse::Reader;

/** Accounts: keeper prefix, extras [cross_unit (writable; the owner's subaccount-0 unit address, existing or not)], then arenas.
Data: arena counts (u8, u8), asset count u8, asset ids u32 x count. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let (context, extras) = KeeperContext::parse(program_id, accounts, reader, 1)?;
    let asset_ids = reader.asset_ids()?;
    reader.finish()?;
    let mut ledger = context.ledger(program_id)?;
    let mut unit = context.unit(program_id)?;
    let mut cross_unit = drawn_cross_unit(&extras[0], &ledger.owner, Some(context.unit_account), program_id)?;
    let now = Clock::get()?.unix_timestamp;

    let before = context.venue.view_margin(context.trader)?;
    if before.position_count == 0 {
        return Err(UnliqError::NothingToLock.into());
    }
    let held = context.held_assets(before.position_count, &asset_ids)?;
    let mut legs = Vec::with_capacity(held.len());
    let mut tolerance_bps = 0;
    for asset in &held {
        if !asset.params.after_hours {
            return Err(UnliqError::LockNotClosedPeriod.into());
        }
        let index_ticks = asset.params.last_known_index_ticks.ok_or(UnliqError::MissingIndexPrice)?;
        let leverage_band_bps = BPS.div_ceil(asset.params.max_leverage.max(1));
        tolerance_bps = tolerance_bps.max(asset.params.liquidation_tolerance_bps);
        legs.push(LockLeg {
            base_lots: asset.view.base_lots,
            mark_ticks: asset.view.mark_price_ticks,
            index_ticks,
            tick_size: asset.params.tick_size,
            maintenance: asset.view.maintenance_margin_quote_lots,
            band_bps: asset.params.after_hours_radius_bps.max(leverage_band_bps).saturating_add(LOCK_EXTRA_BAND_BPS),
            max_funding_per_lot: asset.params.max_funding_per_lot,
        });
    }
    let target = LOCK_TARGET_SCORE.saturating_sub(tolerance_bps / BPS_PER_SCORE_POINT).max(1);
    let required = math::lock_deposit(before.effective_collateral_quote_lots, &legs, target, ledger.lock_hours as u64).ok_or(UnliqError::MissingIndexPrice)?;
    if required == 0 {
        return Err(UnliqError::NothingToLock.into());
    }
    if margin_score(&before) < PACING_BYPASS_SCORE && unit.last_rescue_ts != 0 && now - unit.last_rescue_ts < RESCUE_PACING_SECS {
        return Err(UnliqError::RescuePaced.into());
    }

    let reserve = context.reserve(&ledger)?;
    let funding = context.funding(&ledger, &unit, &reserve)?;
    let amount = math::round_down_to_usdc(required.min(context.drawable(&ledger, &unit, &funding, now)));
    if amount == 0 {
        return Err(UnliqError::NothingToDraw.into());
    }

    guard_signer!(ledger, signer);
    let (from_cross, _, from_lend) = context.fund(&mut ledger, &mut unit, &funding, amount, &signer)?;
    if let Some(cross) = cross_unit.as_mut() {
        cross.cross_money_moved_out(from_cross);
    }
    let after = context.venue.view_margin(context.trader)?;

    unit.record_collateral_before(before.effective_collateral_quote_lots);
    let drawn = unit.drawn.checked_add(amount).ok_or(UnliqError::MathOverflow)?;
    set_drawn(&mut ledger, &mut unit, drawn)?;
    unit.reset_window();
    if amount >= required {
        unit.last_rescue_ts = now;
    }
    let tip = pay_tip(&mut ledger, context.guard, context.guard_usdc, context.keeper_usdc, TIP_BASE, &signer)?;

    emit(&Event {
        owner: ledger.owner,
        amount,
        secondary: required,
        tertiary: from_lend,
        tip,
        score_before: margin_score(&before),
        score_after: margin_score(&after),
        subaccount: unit.subaccount,
        kind: EVENT_LOCK,
        ..Event::default()
    });
    Ok(())
}
