/*! Pure arithmetic for scores, rescue sizing, reserve accounting, fees, locks, the weekly loss window, Storm Mode timing and
the Pyth veto. */

use crate::constants::{
    ARM_RESERVE_PER_MILLE, BPS, EARLY_TRIGGER_GAP, JUPITER_EXCHANGE_PRICE_PRECISION, LOSS_WINDOW_DAYS, MIN_TARGET_GAP, PER_MILLE,
    PHOENIX_QUOTE_DECIMALS, PYTH_VETO_BPS, SAVE_FEE_BPS, SCORE_SCALE, SECS_PER_DAY, STORM_ARM_LEAD_SECS, SWEEP_FULL_SCORE,
    SWEEP_POST_SCORE, SWEEP_TRIGGER_MARGIN, TIP_BASE, TIP_SAVE_SHARE_BPS, TIP_SAVE_SHARE_CAP, USDC, YIELD_FEE_BPS,
};

/** Risk score = maintenance margin / effective collateral x 1000; non-positive collateral is unbounded. */
pub fn score(maintenance: u64, effective: i64) -> u64 {
    if effective <= 0 {
        return u64::MAX;
    }
    ((maintenance as u128 * SCORE_SCALE as u128) / effective as u128).min(u64::MAX as u128) as u64
}

/** Score rounded up, used for the post-check bound. */
pub fn score_ceil(maintenance: u64, effective: i64) -> u64 {
    if effective <= 0 {
        return u64::MAX;
    }
    let numerator = maintenance as u128 * SCORE_SCALE as u128;
    numerator.div_ceil(effective as u128).min(u64::MAX as u128) as u64
}

/** Score at which a rescue starts: the owner's trigger, or with the early option `EARLY_TRIGGER_GAP` below Phoenix's cancel
tier (the score where effective collateral equals cancel margin), never closer than `MIN_TARGET_GAP` to the target. */
pub fn effective_trigger(trigger: u16, target: u16, early: bool, maintenance: u64, cancel_margin: u64) -> u64 {
    if !early || cancel_margin == 0 {
        return trigger as u64;
    }
    let cancel_score = (maintenance as u128 * SCORE_SCALE as u128 / cancel_margin as u128).min(u64::MAX as u128) as u64;
    (trigger as u64).min(cancel_score.saturating_sub(EARLY_TRIGGER_GAP)).max(target as u64 + MIN_TARGET_GAP as u64)
}

/** Highest score a sweep may leave the position at, and the score a partial sweep must reach, both kept
`SWEEP_TRIGGER_MARGIN` below the owner's effective rescue trigger so a sweep never sets up a rescue at the same price. */
pub fn sweep_limits(effective_trigger: u64) -> (u64, u64) {
    let post = SWEEP_POST_SCORE.min(effective_trigger.saturating_sub(SWEEP_TRIGGER_MARGIN));
    (post, post.saturating_sub(SWEEP_POST_SCORE - SWEEP_FULL_SCORE))
}

/** Smallest collateral addition that brings the score to `target` or below. */
pub fn amount_for_score(maintenance: u64, effective: i64, target: u64) -> u64 {
    let required = (maintenance as u128 * SCORE_SCALE as u128).div_ceil(target.max(1) as u128);
    let required = required.min(i128::MAX as u128) as i128;
    let gap = required - effective as i128;
    if gap <= 0 {
        0
    } else {
        gap.min(u64::MAX as i128) as u64
    }
}

pub fn round_up_to_usdc(amount: u64) -> u64 {
    amount.div_ceil(USDC).saturating_mul(USDC)
}

pub fn round_down_to_usdc(amount: u64) -> u64 {
    amount / USDC * USDC
}

pub fn add_collateral(effective: i64, amount: u64) -> i64 {
    effective.saturating_add(amount.min(i64::MAX as u64) as i64)
}

/** Most a unit may draw now: its cap headroom, limited by money not reserved for other units' pins. */
pub fn drawable(cap: u64, drawn: u64, available: u64, others_unused_pins: u64) -> u64 {
    cap.saturating_sub(drawn).min(available.saturating_sub(others_unused_pins))
}

/** UTC day number of a unix timestamp. */
pub fn day_of(timestamp: i64) -> i64 {
    timestamp.div_euclid(SECS_PER_DAY)
}

/** Money lost over the last `LOSS_WINDOW_DAYS` days, today included. Buckets for days after `last_day` still hold a week-old
value, so only the buckets from `last_day` back to the window's first day count. */
pub fn window_losses(by_day: &[u64; LOSS_WINDOW_DAYS], last_day: i64, today: i64) -> u64 {
    let days = LOSS_WINDOW_DAYS as i64;
    let stale = (today - last_day).clamp(0, days);
    (0..days - stale).fold(0u64, |sum, back| sum.saturating_add(by_day[(last_day - back).rem_euclid(days) as usize]))
}

/** Adds `amount` to today's bucket, first clearing the buckets of days since `last_day`, which hold week-old values. */
pub fn record_loss(by_day: &mut [u64; LOSS_WINDOW_DAYS], last_day: &mut i64, today: i64, amount: u64) {
    let days = LOSS_WINDOW_DAYS as i64;
    if today > *last_day {
        for ahead in 0..(today - *last_day).min(days) {
            by_day[(today - ahead).rem_euclid(days) as usize] = 0;
        }
        *last_day = today;
    }
    let bucket = &mut by_day[last_day.rem_euclid(days) as usize];
    *bucket = bucket.saturating_add(amount);
}

/** What the weekly limit still allows: the limit minus money in positions and money lost this week; zero limit is off. */
pub fn weekly_headroom(weekly_limit: u64, drawn_total: u64, losses: u64) -> u64 {
    if weekly_limit == 0 {
        return u64::MAX;
    }
    weekly_limit.saturating_sub(drawn_total.saturating_add(losses))
}

/** Storm Mode runs from `STORM_ARM_LEAD_SECS` before the owner's event start until its end. */
pub fn storm_active(start: i64, end: i64, now: i64) -> bool {
    start != 0 && now >= start.saturating_sub(STORM_ARM_LEAD_SECS) && now < end
}

/** Cross-account money that can move to a child while the cross account stays at or below `post_score`. */
pub fn cross_spare(maintenance: u64, effective: i64, withdrawable: u64, post_score: u64) -> u64 {
    if effective <= 0 {
        return 0;
    }
    let keep = (maintenance as u128 * SCORE_SCALE as u128).div_ceil(post_score.max(1) as u128);
    let spare = (effective as u128).saturating_sub(keep);
    spare.min(withdrawable as u128) as u64
}

/** Next-rescue reserve for an armed unit: 1.1 x 0.75 x maintenance margin, in whole USDC. */
pub fn arm_need(maintenance: u64) -> u64 {
    round_up_to_usdc(((maintenance as u128 * ARM_RESERVE_PER_MILLE as u128).div_ceil(PER_MILLE as u128)) as u64)
}

/** Keeper tip for a rescue: base plus 0.25% of the amount saved, the share capped at 1 USDC. */
pub fn rescue_tip(amount: u64) -> u64 {
    let share = (amount as u128 * TIP_SAVE_SHARE_BPS as u128 / BPS as u128) as u64;
    TIP_BASE + share.min(TIP_SAVE_SHARE_CAP)
}

/** USDC value of Jupiter Lend jlUSDC shares at the lending account's stored exchange price; saturates rather than wraps. */
pub fn lend_value(shares: u64, token_exchange_price: u64) -> u64 {
    u64::try_from(shares as u128 * token_exchange_price as u128 / JUPITER_EXCHANGE_PRICE_PRECISION).unwrap_or(u64::MAX)
}

pub fn save_fee(moved: u64) -> u64 {
    (moved as u128 * SAVE_FEE_BPS as u128 / BPS as u128) as u64
}

/** Yield fee on a withdrawal and the principal left afterwards. Gains are realised pro rata to the amount withdrawn. Rounding the
realised gain down first changes nothing: the floor of a floor divided by `BPS / YIELD_FEE_BPS` equals the floor of the exact share. */
pub fn yield_fee(total_value: u64, principal: u64, amount: u64) -> (u64, u64) {
    if total_value == 0 {
        return (0, principal.saturating_sub(amount));
    }
    let gain = total_value.saturating_sub(principal);
    let realised = (gain as u128 * amount.min(total_value) as u128 / total_value as u128) as u64;
    let fee = (realised as u128 * YIELD_FEE_BPS as u128 / BPS as u128) as u64;
    (fee, principal.saturating_sub(amount - realised))
}

/** One leg of a closed-period position, in Phoenix units. */
#[derive(Clone, Copy, Debug)]
pub struct LockLeg {
    pub base_lots: i64,
    pub mark_ticks: u64,
    pub index_ticks: u64,
    pub tick_size: u64,
    pub maintenance: u64,
    pub band_bps: u64,
    pub max_funding_per_lot: u64,
}

/** Adverse band-edge price for a leg: below the index for longs, above for shorts. */
pub fn band_edge_ticks(leg: &LockLeg) -> u64 {
    let index = leg.index_ticks as u128;
    if leg.base_lots >= 0 {
        (index * (BPS - leg.band_bps.min(BPS)) as u128 / BPS as u128) as u64
    } else {
        (index * (BPS + leg.band_bps) as u128).div_ceil(BPS as u128).min(u64::MAX as u128) as u64
    }
}

/** Collateral to add so the account stays at or below `target` with every leg at its band edge after `funding_hours` hourly
funding payments at the market maximum. None when a leg has no mark price, since its maintenance cannot be scaled to the edge. */
pub fn lock_deposit(effective: i64, legs: &[LockLeg], target: u64, funding_hours: u64) -> Option<u64> {
    let mut effective_at_edge = effective as i128;
    let mut maintenance_at_edge: u128 = 0;
    for leg in legs {
        if leg.mark_ticks == 0 {
            return None;
        }
        let edge = band_edge_ticks(leg) as i128;
        let move_ticks = edge - leg.mark_ticks as i128;
        effective_at_edge += leg.base_lots as i128 * move_ticks * leg.tick_size as i128;
        let funding = funding_hours as i128 * leg.max_funding_per_lot as i128 * (leg.base_lots as i128).abs();
        effective_at_edge -= funding;
        maintenance_at_edge += (leg.maintenance as u128 * edge as u128).div_ceil(leg.mark_ticks as u128);
    }
    let required = (maintenance_at_edge * SCORE_SCALE as u128).div_ceil(target.max(1) as u128) as i128;
    let gap = required - effective_at_edge;
    Some(if gap <= 0 { 0 } else { round_up_to_usdc(gap.min(u64::MAX as i128) as u64) })
}

/** Phoenix and Pyth prices as integers of one common power of ten, or `None` on overflow. Phoenix's price is ticks x tick size
(quote lots per base lot) x 10^(base_lot_decimals - 6). */
fn aligned_prices(phoenix_ticks: u64, tick_size: u64, base_lot_decimals: i8, pyth_price: i64, pyth_exponent: i32) -> Option<(i128, i128)> {
    let mut phoenix = phoenix_ticks as i128 * tick_size as i128;
    let mut pyth = pyth_price as i128;
    let phoenix_exponent = base_lot_decimals as i32 - PHOENIX_QUOTE_DECIMALS;
    let diff = phoenix_exponent.checked_sub(pyth_exponent)?;
    if diff >= 0 {
        phoenix = phoenix.checked_mul(10i128.checked_pow(diff as u32)?)?;
    } else {
        pyth = pyth.checked_mul(10i128.checked_pow((-diff) as u32)?)?;
    }
    Some((phoenix, pyth))
}

/** True when Phoenix's mark is more than 1% kinder to the position than Pyth, which defers a sweep. */
pub fn pyth_vetoes_sweep(long: bool, phoenix_ticks: u64, tick_size: u64, base_lot_decimals: i8, pyth_price: i64, pyth_exponent: i32) -> bool {
    if pyth_price <= 0 {
        return false;
    }
    let Some((phoenix, pyth)) = aligned_prices(phoenix_ticks, tick_size, base_lot_decimals, pyth_price, pyth_exponent) else {
        return false;
    };
    let scale = BPS as i128;
    if long {
        phoenix * scale > pyth * (scale + PYTH_VETO_BPS as i128)
    } else {
        phoenix * scale < pyth * (scale - PYTH_VETO_BPS as i128)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn score_matches_definition() {
        assert_eq!(score(196_800_000, 238_800_000), 824);
        assert_eq!(score(1, 0), u64::MAX);
        assert_eq!(score(1, -5), u64::MAX);
        assert_eq!(score_ceil(1, 3), 334);
    }

    #[test]
    fn rescue_amount_restores_target() {
        let amount = amount_for_score(196_800_000, 238_800_000, 500);
        assert_eq!(amount, 154_800_000);
        assert_eq!(round_up_to_usdc(amount), 155_000_000);
        let post = score(196_800_000, add_collateral(238_800_000, round_up_to_usdc(amount)));
        assert!(post <= 500);
        assert_eq!(amount_for_score(100, 1_000, 500), 0);
    }

    #[test]
    fn drawable_respects_cap_and_other_pins() {
        assert_eq!(drawable(450, 0, 600, 0), 450);
        assert_eq!(drawable(450, 400, 600, 0), 50);
        assert_eq!(drawable(450, 0, 600, 300), 300);
        assert_eq!(drawable(450, 0, 100, 300), 0);
    }

    #[test]
    fn losses_count_for_seven_days_then_expire() {
        let (mut by_day, mut last_day) = ([0u64; LOSS_WINDOW_DAYS], 0i64);
        assert_eq!(window_losses(&by_day, last_day, 20_000), 0, "an empty record");
        record_loss(&mut by_day, &mut last_day, 20_000, 30);
        record_loss(&mut by_day, &mut last_day, 20_000, 5);
        record_loss(&mut by_day, &mut last_day, 20_003, 10);
        assert_eq!(window_losses(&by_day, last_day, 20_003), 45);
        assert_eq!(window_losses(&by_day, last_day, 20_006), 45, "day 20,000 is still inside the 7-day window");
        assert_eq!(window_losses(&by_day, last_day, 20_007), 10, "day 20,000 has left the window");
        assert_eq!(window_losses(&by_day, last_day, 20_010), 0);
        record_loss(&mut by_day, &mut last_day, 20_007, 1);
        assert_eq!(window_losses(&by_day, last_day, 20_007), 11, "the reused bucket was cleared first");
        record_loss(&mut by_day, &mut last_day, 30_000, 2);
        assert_eq!(window_losses(&by_day, last_day, 30_000), 2, "a long gap clears every bucket");
        assert_eq!(day_of(86_399), 0);
        assert_eq!(day_of(86_400), 1);
    }

    #[test]
    fn weekly_headroom_counts_positions_and_losses() {
        assert_eq!(weekly_headroom(0, 500, 500), u64::MAX, "off");
        assert_eq!(weekly_headroom(400, 100, 50), 250);
        assert_eq!(weekly_headroom(400, 300, 200), 0);
    }

    #[test]
    fn storm_mode_starts_before_the_event_and_ends_with_it() {
        assert!(!storm_active(0, 0, 1_000_000), "none set");
        assert!(!storm_active(1_000_000, 1_010_000, 1_000_000 - STORM_ARM_LEAD_SECS - 1));
        assert!(storm_active(1_000_000, 1_010_000, 1_000_000 - STORM_ARM_LEAD_SECS));
        assert!(storm_active(1_000_000, 1_010_000, 1_009_999));
        assert!(!storm_active(1_000_000, 1_010_000, 1_010_000));
    }

    #[test]
    fn cross_spare_keeps_cross_at_post_score() {
        let spare = cross_spare(100, 1_000, u64::MAX, 500);
        assert_eq!(spare, 800);
        assert!(score(100, 1_000 - spare as i64) <= 500);
        assert_eq!(cross_spare(100, 1_000, 50, 500), 50);
        assert_eq!(cross_spare(600, 1_000, 500, 500), 0);
    }

    #[test]
    fn tip_share_is_capped() {
        assert_eq!(rescue_tip(155 * USDC), 20_000 + 387_500);
        assert_eq!(rescue_tip(10_000 * USDC), 20_000 + USDC);
    }

    #[test]
    fn lend_value_uses_exchange_price() {
        assert_eq!(lend_value(932_921_562, 1_071_901_067_054), 999_999_617);
    }

    #[test]
    fn yield_fee_is_pro_rata_on_gain() {
        let (fee, principal) = yield_fee(1_100, 1_000, 550);
        assert_eq!(fee, 5);
        assert_eq!(principal, 500);
        let (fee, principal) = yield_fee(900, 1_000, 450);
        assert_eq!(fee, 0);
        assert_eq!(principal, 550);
    }

    #[test]
    fn lock_deposit_covers_the_band_edge_and_refuses_a_leg_without_a_mark() {
        let leg = LockLeg {
            base_lots: 100,
            mark_ticks: 10_970,
            index_ticks: 10_970,
            tick_size: 1_000,
            maintenance: 54_850_000,
            band_bps: 1_050,
            max_funding_per_lot: 0,
        };
        let deposit = lock_deposit(1_097_000_000 / 15 * 2, &[leg], 950, 72).unwrap();
        let edge = band_edge_ticks(&leg);
        assert_eq!(edge, 9_818);
        let effective_after = 1_097_000_000 / 15 * 2 + deposit as i64 + 100 * (edge as i64 - 10_970) * 1_000;
        let maintenance_after = (54_850_000u128 * edge as u128).div_ceil(10_970) as u64;
        assert!(score(maintenance_after, effective_after) <= 950);
        assert_eq!(lock_deposit(10_000_000_000, &[leg], 950, 72), Some(0));
        assert_eq!(lock_deposit(10_000_000_000, &[LockLeg { mark_ticks: 0, ..leg }], 950, 72), None, "a leg with no mark price refuses the lock");
    }

    #[test]
    fn a_shorter_closed_period_needs_less_funding_cover() {
        let leg = LockLeg { base_lots: 100, mark_ticks: 10_970, index_ticks: 10_970, tick_size: 1_000, maintenance: 54_850_000, band_bps: 1_050, max_funding_per_lot: 100_000 };
        let weekend = lock_deposit(1_097_000_000 / 15 * 2, &[leg], 950, 48).unwrap();
        let holiday = lock_deposit(1_097_000_000 / 15 * 2, &[leg], 950, 72).unwrap();
        assert!(weekend < holiday, "48 h {weekend} < 72 h {holiday}");
        assert_eq!(holiday - weekend, 24 * 100_000 * 100, "24 extra hours of maximum funding on 100 lots (a whole number of USDC)");
    }

    #[test]
    fn early_trigger_sits_below_the_cancel_tier_but_above_the_target() {
        assert_eq!(effective_trigger(800, 500, false, 500, 750), 800, "off: the owner's trigger");
        assert_eq!(effective_trigger(800, 500, true, 500, 750), 666 - 25, "cancel tier at 666, 25 below it");
        assert_eq!(effective_trigger(800, 500, true, 500, 700), 714 - 25, "markets with a 70% cancel tier");
        assert_eq!(effective_trigger(620, 500, true, 500, 750), 620, "an owner trigger already below the tier stays");
        assert_eq!(effective_trigger(800, 600, true, 500, 750), 700, "never within 100 of the target");
        assert_eq!(effective_trigger(800, 500, true, 500, 0), 800, "no cancel margin reported: the owner's trigger");
    }

    #[test]
    fn sweep_limits_stay_below_the_trigger() {
        assert_eq!(sweep_limits(800), (500, 450), "a high trigger keeps the fixed limits");
        assert_eq!(sweep_limits(550), (500, 450));
        assert_eq!(sweep_limits(500), (450, 400), "a trigger at 500 pulls both limits down");
        assert_eq!(sweep_limits(400), (350, 300), "the owner's lowest trigger setting");
    }

    #[test]
    fn pyth_veto_compares_in_common_units() {
        assert!(pyth_vetoes_sweep(true, 103_000, 1, 3, 100_000_000, -6));
        assert!(!pyth_vetoes_sweep(true, 100_500, 1, 3, 100_000_000, -6));
        assert!(pyth_vetoes_sweep(false, 98_000, 1, 3, 100_000_000, -6));
        assert!(!pyth_vetoes_sweep(false, 99_500, 1, 3, 100_000_000, -6));
        assert!(!pyth_vetoes_sweep(true, 103_000, 1, 3, 0, -6));
    }
}
