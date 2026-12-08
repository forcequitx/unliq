/*! Moves money from Jupiter Lend to the instant tier once a unit's score reaches the arm level, or while the owner's Storm Mode event window
is open, within the cap and the weekly limit, so a rescue does not wait on Lend. The unit stays armed until its score is more than
`ARM_RELEASE_BAND` below that level; `instant_surplus` is then lent back unless Lend is paused. Only an arm moving money for an unarmed unit is tipped. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;

use super::shared::accounting::{Reserve, lend_withdrawable, pay_tip, set_armed_need};
use super::shared::guard::guard_signer;
use super::shared::keeper_context::{KeeperContext, margin_score};
use crate::constants::{ARM_RELEASE_BAND, BPS, TIP_BASE};
use crate::events::{EVENT_ARM, Event, emit};
use crate::external;
use crate::math;
use crate::parse::Reader;
use crate::state::Ledger;

/** Accounts: keeper prefix, no extras, then arenas. Data: global_trader_index_count u8, active_trader_buffer_count u8. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let (context, _) = KeeperContext::parse(program_id, accounts, reader, 0)?;
    reader.finish()?;
    let mut ledger = context.ledger(program_id)?;
    let mut unit = context.unit(program_id)?;
    let now = Clock::get()?.unix_timestamp;

    let margin = context.venue.view_margin(context.trader)?;
    let score = margin_score(&margin);
    let need_before = unit.armed_need;
    let held = need_before > 0 && score.saturating_add(ARM_RELEASE_BAND) >= ledger.arm_score as u64;
    let need = if score >= ledger.arm_score as u64 || held || ledger.storm_active(now) {
        math::arm_need(margin.maintenance_margin_quote_lots).min(unit.cap.saturating_sub(unit.drawn)).min(ledger.weekly_headroom(now))
    } else {
        0
    };
    set_armed_need(&mut ledger, &mut unit, need);

    let reserve = context.reserve(&ledger)?;
    let moved = if need > 0 {
        let shortfall = ledger.armed_need_total.saturating_sub(reserve.instant);
        math::round_up_to_usdc(shortfall).min(math::round_down_to_usdc(lend_withdrawable(&ledger, &context.jupiter, &reserve)?))
    } else {
        0
    };
    let relent = if need == 0 && !external::jupiter_paused(context.jupiter.liquidity, context.jupiter.supply_position)? { instant_surplus(&ledger, &reserve) } else { 0 };

    let mut tip = 0;
    if moved > 0 || relent > 0 {
        guard_signer!(ledger, signer);
        if moved > 0 {
            context.jupiter.withdraw(context.guard, context.guard_usdc, context.ember.usdc_mint, context.token_program, moved, &signer)?;
        }
        if relent > 0 {
            context.jupiter.deposit(context.guard, context.guard_usdc, context.ember.usdc_mint, context.token_program, relent, &signer)?;
        }
        if need_before == 0 && moved > 0 {
            tip = pay_tip(&mut ledger, context.guard, context.guard_usdc, context.keeper_usdc, TIP_BASE, &signer)?;
        }
    }

    if need != need_before || moved > 0 || relent > 0 {
        emit(&Event {
            owner: ledger.owner,
            amount: moved,
            secondary: need,
            tertiary: relent,
            tip,
            score_before: score,
            subaccount: unit.subaccount,
            kind: EVENT_ARM,
            ..Event::default()
        });
    }
    Ok(())
}

/** Instant money, in whole USDC, above what stays instant: the larger of every unit's armed need and the owner's instant share of
the reserve (`1 - lend_share_bps`), so lending it back never takes money a rescue was armed with. */
fn instant_surplus(ledger: &Ledger, reserve: &Reserve) -> u64 {
    let instant_share = (reserve.value() as u128 * BPS.saturating_sub(ledger.lend_share_bps as u64) as u128 / BPS as u128) as u64;
    math::round_down_to_usdc(reserve.instant.saturating_sub(instant_share.max(ledger.armed_need_total)))
}
