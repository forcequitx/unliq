/*! `arm`: at or above the arm score, or ahead of an owner-marked Storm Mode event, the keeper moves the next rescue's money
from Jupiter Lend to the instant tier, within the weekly limit, and lends it back once the unit is no longer armed. */

use unliq::constants::{ARM_RELEASE_BAND, TIP_BASE, USDC};
use unliq::instructions::tag;
use unliq_tests::client::{Policy, policy};
use unliq_tests::{BTC_ASSET_ID, Env, PROTECTED_SUBACCOUNT as SUB};
use solana_signer::Signer;

#[test]
fn storm_mode_pre_arms_a_healthy_position_inside_the_weekly_limit() {
    let mut env = Env::lend_only_position(450 * USDC);
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    let arm = env.keeper_ix(tag::ARM, SUB, vec![], vec![]);
    assert!(env.score(SUB) < 600, "healthy: below the arm score");

    let user = env.user.pubkey();
    let now = env.now();
    let storm = Policy { weekly_limit: 10 * USDC, storm_start_ts: now + 600, storm_end_ts: now + 3_600, ..policy(600, 800, 500, 10_000, 3_600) };
    env.send_as_user(vec![env.unliq.set_policy(&user, &storm)]).expect("mark an event starting in 10 minutes");
    env.send_as_keeper(vec![arm.clone()]).expect("arm inside the storm lead time");
    let unit = env.unit(SUB);
    assert_eq!(unit.armed_need, 10 * USDC, "pre-armed, but never more than the weekly limit allows");
    let instant = env.token_amount(&accounts.guard_usdc) - env.ledger().escrow;
    assert!(instant >= unit.armed_need, "instant tier {instant} holds the prepared rescue");

    let observe = env.observe_ix(SUB, &[BTC_ASSET_ID]);
    env.send_as_keeper(vec![observe]).expect("a healthy sample during the event");
    assert_eq!(env.unit(SUB).armed_need, 10 * USDC, "a sample does not undo Storm Mode's preparation");

    env.warp(3_601);
    env.send_as_keeper(vec![arm]).expect("arm after the event");
    assert_eq!(env.unit(SUB).armed_need, 0, "after the event a healthy position needs nothing armed");
    let instant = env.token_amount(&accounts.guard_usdc) - env.ledger().escrow;
    assert!(instant < USDC, "with a 100% lend share the armed money goes back to Jupiter Lend, leaving {instant}");
}

#[test]
fn a_disarming_arm_lends_the_armed_money_back_and_a_sample_leaves_it_armed() {
    let mut env = Env::lend_only_position(450 * USDC);
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    let arm = env.keeper_ix(tag::ARM, SUB, vec![], vec![]);
    env.move_score_into(600, 800);
    env.send_as_keeper(vec![arm.clone()]).expect("arm");
    let armed = env.unit(SUB).armed_need;
    assert!(armed > 0);

    env.set_btc_price(100_000.0);
    assert!(env.score(SUB) < 600, "the position recovered below the arm score");
    env.send_as_keeper(vec![env.observe_ix(SUB, &[BTC_ASSET_ID])]).expect("a healthy sample");
    assert_eq!(env.unit(SUB).armed_need, armed, "a sample moves no money, so it leaves the need for arm to clear");

    let keeper_before = env.token_amount(&env.keeper_usdc);
    env.send_as_keeper(vec![arm]).expect("disarm");
    assert_eq!(env.unit(SUB).armed_need, 0);
    assert_eq!(env.ledger().armed_need_total, 0);
    let instant = env.token_amount(&accounts.guard_usdc) - env.ledger().escrow;
    assert!(instant < USDC, "the armed money went back to Jupiter Lend, leaving {instant} instant");
    assert_eq!(env.token_amount(&env.keeper_usdc), keeper_before, "lending the money back pays no tip");
}

/** Lowers the BTC price from $100,000 toward the liquidation price in fine steps until the protected score is in [low, high). */
fn lower_price_until_score_in(env: &mut Env, low: u64, high: u64) {
    let liquidation = env.liquidation_price_usd(SUB);
    for step in 0..=500 {
        env.set_btc_price(100_000.0 - (100_000.0 - liquidation) * step as f64 / 500.0);
        if (low..high).contains(&env.score(SUB)) {
            return;
        }
    }
    panic!("no price put the score in [{low}, {high})");
}

/** A score moving between the arm score and 50 below it keeps the unit armed, so the money moves once and one tip is paid. */
#[test]
fn a_score_hovering_at_the_arm_score_moves_the_money_once_and_pays_one_tip() {
    let mut env = Env::lend_only_position(450 * USDC);
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    let arm = env.keeper_ix(tag::ARM, SUB, vec![], vec![]);
    let (keeper_before, escrow_before) = (env.token_amount(&env.keeper_usdc), env.ledger().escrow);
    for round in 0..5 {
        lower_price_until_score_in(&mut env, 600, 650);
        env.send_as_keeper(vec![arm.clone()]).expect("arm at or above the arm score");
        lower_price_until_score_in(&mut env, 600 - ARM_RELEASE_BAND, 600);
        env.send_as_keeper(vec![arm.clone()]).expect("arm inside the release band");
        let unit = env.unit(SUB);
        assert!(unit.armed_need > 0, "round {round}: still armed inside the band");
        assert!(env.token_amount(&accounts.guard_usdc) - env.ledger().escrow >= unit.armed_need, "round {round}: the armed money stayed instant");
    }
    assert_eq!(env.token_amount(&env.keeper_usdc) - keeper_before, TIP_BASE, "ten arms around the arm score paid one tip");
    assert_eq!(escrow_before - env.ledger().escrow, TIP_BASE);
}

#[test]
fn arm_moves_lend_money_to_the_instant_tier() {
    let mut env = Env::lend_only_position(450 * USDC);
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    let arm = env.keeper_ix(tag::ARM, SUB, vec![], vec![]);
    env.send_as_keeper(vec![arm.clone()]).expect("arm below threshold is a no-op");
    assert_eq!(env.unit(SUB).armed_need, 0);
    assert_eq!(env.token_amount(&accounts.guard_usdc), USDC);

    env.move_score_into(600, 800);
    let keeper_before = env.token_amount(&env.keeper_usdc);
    env.send_as_keeper(vec![arm]).expect("arm");
    let unit = env.unit(SUB);
    assert!(unit.armed_need > 0);
    let instant = env.token_amount(&accounts.guard_usdc) - env.ledger().escrow;
    assert!(instant >= unit.armed_need, "instant tier {instant} covers the next rescue {}", unit.armed_need);
    assert_eq!(env.token_amount(&env.keeper_usdc) - keeper_before, TIP_BASE);
}
