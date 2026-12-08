/*! The atomic rescue: Hawkeye read, drawable check (cap, pins, weekly limit, whole USDC so no dust rescue earns a tip or spends
a Phoenix permission action), funding (cross, instant, Lend), Ember wrap, Phoenix deposit, Hawkeye re-read. Only a rescue that
reaches its target starts the pacing gap, so a rescue shrunk by a momentary funding shortage never delays the next one. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;

use super::shared::accounting::{drawn_cross_unit, pay_tip, set_armed_need, set_drawn};
use super::shared::guard::guard_signer;
use super::shared::keeper_context::{KeeperContext, margin_score};
use crate::constants::{PACING_BYPASS_SCORE, POST_CHECK_SLACK, RESCUE_PACING_SECS, USEFUL_SCORE_LIMIT};
use crate::error::UnliqError;
use crate::events::{EVENT_RESCUE, Event, emit};
use crate::math;
use crate::parse::Reader;

/** Accounts: keeper prefix, extras [cross_unit (writable; the owner's subaccount-0 unit address, existing or not)], then arenas.
Data: global_trader_index_count u8, active_trader_buffer_count u8. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let (context, extras) = KeeperContext::parse(program_id, accounts, reader, 1)?;
    reader.finish()?;
    let mut ledger = context.ledger(program_id)?;
    let mut unit = context.unit(program_id)?;
    let mut cross_unit = drawn_cross_unit(&extras[0], &ledger.owner, Some(context.unit_account), program_id)?;
    let now = Clock::get()?.unix_timestamp;

    let before = context.venue.view_margin(context.trader)?;
    let maintenance = before.maintenance_margin_quote_lots;
    let effective = before.effective_collateral_quote_lots;
    let score_before = margin_score(&before);
    let trigger = ledger.effective_trigger(maintenance, before.cancel_margin_quote_lots);
    if score_before < trigger {
        return Err(UnliqError::BelowTrigger.into());
    }
    if score_before < PACING_BYPASS_SCORE && unit.last_rescue_ts != 0 && now - unit.last_rescue_ts < RESCUE_PACING_SECS {
        return Err(UnliqError::RescuePaced.into());
    }

    let needed = math::round_up_to_usdc(math::amount_for_score(maintenance, effective, ledger.target_score as u64));
    let reserve = context.reserve(&ledger)?;
    let funding = context.funding(&ledger, &unit, &reserve)?;
    let amount = math::round_down_to_usdc(needed.min(context.drawable(&ledger, &unit, &funding, now)));
    if amount == 0 {
        return Err(UnliqError::NothingToDraw.into());
    }
    let effective_after = math::add_collateral(effective, amount);
    if math::score(maintenance, effective_after) >= USEFUL_SCORE_LIMIT {
        return Err(UnliqError::RescueNotUseful.into());
    }
    let projected_ceiling = math::score_ceil(maintenance, effective_after).saturating_add(POST_CHECK_SLACK);

    guard_signer!(ledger, signer);
    let (from_cross, _, from_lend) = context.fund(&mut ledger, &mut unit, &funding, amount, &signer)?;
    if let Some(cross) = cross_unit.as_mut() {
        cross.cross_money_moved_out(from_cross);
    }

    let after = context.venue.view_margin(context.trader)?;
    let score_after = margin_score(&after);
    if score_after > projected_ceiling {
        return Err(UnliqError::PostCheckFailed.into());
    }

    unit.record_collateral_before(effective);
    let drawn = unit.drawn.checked_add(amount).ok_or(UnliqError::MathOverflow)?;
    set_drawn(&mut ledger, &mut unit, drawn)?;
    set_armed_need(&mut ledger, &mut unit, 0);
    if amount >= needed {
        unit.last_rescue_ts = now;
    }
    unit.reset_window();
    ledger.rescues = ledger.rescues.checked_add(1).ok_or(UnliqError::MathOverflow)?;
    ledger.saved_total = ledger.saved_total.saturating_add(amount);
    let tip = pay_tip(&mut ledger, context.guard, context.guard_usdc, context.keeper_usdc, math::rescue_tip(amount), &signer)?;

    emit(&Event {
        owner: ledger.owner,
        amount,
        secondary: from_cross,
        tertiary: from_lend,
        tip,
        score_before,
        score_after,
        subaccount: unit.subaccount,
        kind: EVENT_RESCUE,
        ..Event::default()
    });
    Ok(())
}
