/*! The reserve: deposits split between the instant tier and Jupiter Lend, withdrawals respect the owner, pins and escrow and
pay the yield fee (deferred when the treasury cannot receive it), and `set_policy` keeps every field inside its bounds. */

use unliq::constants::{LENDING_EXCHANGE_PRICE_OFFSET, USDC};
use unliq::error::UnliqError;
use unliq_tests::client::{Policy, policy};
use unliq_tests::{Env, custom_error, expect_success, failure_logs};
use solana_signer::Signer;

#[test]
fn deposit_splits_into_jupiter_lend_and_withdraw_respects_pins_and_escrow() {
    let mut env = Env::with_ledger();
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    env.send_as_user(vec![env.deposit_ix(1_000 * USDC, 5 * USDC)]).expect("deposit");
    let ledger = env.ledger();
    assert_eq!(ledger.principal, 1_000 * USDC);
    assert_eq!(ledger.escrow, 5 * USDC);
    assert_eq!(env.token_amount(&accounts.guard_usdc), 200 * USDC + 5 * USDC, "20% stays instant plus escrow");
    assert!(env.token_amount(&accounts.guard_jl) > 0, "80% went to Jupiter Lend as jlUSDC");

    let set_pin = env.unliq.set_unit(&env.user.pubkey(), 1, 450 * USDC, 900 * USDC, None);
    env.send_as_user(vec![set_pin]).expect("pin 900");
    let result = env.send_as_user(vec![env.withdraw_ix(200 * USDC, 0)]);
    assert_eq!(custom_error(&result), Some(UnliqError::PinsExceedReserve as u32), "{}", failure_logs(&result));
    let result = env.send_as_user(vec![env.withdraw_ix(5_000 * USDC, 0)]);
    assert_eq!(custom_error(&result), Some(UnliqError::InsufficientReserve as u32));
    let result = env.send_as_user(vec![env.withdraw_ix(0, 6 * USDC)]);
    assert_eq!(custom_error(&result), Some(UnliqError::InsufficientEscrow as u32));

    let before = env.token_amount(&env.user_usdc);
    env.send_as_user(vec![env.withdraw_ix(90 * USDC, 5 * USDC)]).expect("withdraw within pins");
    assert_eq!(env.token_amount(&env.user_usdc) - before, 95 * USDC, "no gain yet, so no yield fee");
    assert_eq!(env.ledger().escrow, 0);
}

/** A reserve of 1,001 USDC (and an `escrow` tip escrow) with 30 days of Jupiter Lend interest; returns its value and the
yield fee a full withdrawal owes. */
fn reserve_with_yield(escrow: u64) -> (Env, u64, u64) {
    let mut env = Env::with_ledger();
    env.send_as_user(vec![env.deposit_ix(1_000 * USDC, escrow)]).expect("deposit");
    env.warp_clock(30 * 86_400);
    env.send_as_user(vec![env.deposit_ix(USDC, 0)]).expect("small deposit refreshes Jupiter's exchange price");
    let ledger = env.ledger();
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    let lending = env.ctx.svm.get_account(&env.unliq.jupiter.lending).unwrap();
    let price_bytes = &lending.data[LENDING_EXCHANGE_PRICE_OFFSET..LENDING_EXCHANGE_PRICE_OFFSET + 8];
    let price = u64::from_le_bytes(price_bytes.try_into().unwrap());
    let instant = env.token_amount(&accounts.guard_usdc) - ledger.escrow - ledger.fees_owed;
    let value = instant + unliq::math::lend_value(env.token_amount(&accounts.guard_jl), price);
    let (fee, _) = unliq::math::yield_fee(value, ledger.principal, value);
    assert!(fee > 0, "30 days of interest owe a fee");
    (env, value, fee)
}

#[test]
fn lend_yield_accrues_and_the_withdrawal_pays_the_yield_fee() {
    let (mut env, value, _) = reserve_with_yield(0);
    let treasury_before = env.token_amount(&env.treasury_usdc);
    let user_before = env.token_amount(&env.user_usdc);
    assert!(value > 1_001 * USDC, "30 days of Jupiter Lend interest should exceed 0: value {value}");

    env.send_as_user(vec![env.withdraw_ix(value, 0)]).expect("withdraw everything");
    let fee = env.token_amount(&env.treasury_usdc) - treasury_before;
    let received = env.token_amount(&env.user_usdc) - user_before;
    assert_eq!(fee + received, value);
    let expected_fee = (value - 1_001 * USDC) / 10;
    assert!(fee.abs_diff(expected_fee) <= 1, "fee {fee} expected about {expected_fee}");
    assert_eq!(env.ledger().principal, 0);
}

#[test]
fn a_frozen_treasury_defers_the_yield_fee_and_the_next_deposit_pays_it() {
    let (mut env, value, fee) = reserve_with_yield(2 * USDC);
    env.set_treasury_state(2);
    let treasury = env.token_amount(&env.treasury_usdc);
    let wallet = env.token_amount(&env.user_usdc);
    expect_success(env.send_as_user(vec![env.withdraw_ix(value, 2 * USDC)]), "withdraw");
    assert_eq!(env.token_amount(&env.user_usdc) - wallet, value - fee + 2 * USDC, "the owner gets everything but the fee");
    assert_eq!(env.ledger().fees_owed, fee, "the fee waits in the guard");
    assert_eq!(env.token_amount(&env.treasury_usdc), treasury);

    env.set_treasury_state(1);
    env.send_as_user(vec![env.deposit_ix(10 * USDC, 0)]).expect("deposit once the treasury is open again");
    assert_eq!(env.ledger().fees_owed, 0);
    assert_eq!(env.token_amount(&env.treasury_usdc) - treasury, fee, "the owed fee reached the treasury");
}

#[test]
fn a_closed_treasury_never_blocks_a_withdrawal() {
    let (mut env, value, fee) = reserve_with_yield(2 * USDC);
    env.close_treasury();
    let wallet = env.token_amount(&env.user_usdc);
    expect_success(env.send_as_user(vec![env.withdraw_ix(value, 2 * USDC)]), "withdraw");
    assert_eq!(env.token_amount(&env.user_usdc) - wallet, value - fee + 2 * USDC);
    assert_eq!(env.ledger().fees_owed, fee);
}

#[test]
fn set_policy_rejects_out_of_range_values_and_stores_valid_ones() {
    let mut env = Env::with_ledger();
    let user = env.user.pubkey();
    let rejected = |policy: Policy, reason: &str, env: &mut Env| {
        let ix = env.unliq.set_policy(&user, &policy);
        assert_eq!(custom_error(&env.send_as_user(vec![ix])), Some(UnliqError::InvalidPolicy as u32), "{reason}");
    };
    rejected(policy(600, 990, 500, 8_000, 3_600), "trigger above 950", &mut env);
    rejected(policy(300, 350, 200, 8_000, 3_600), "trigger under 400", &mut env);
    rejected(policy(850, 800, 500, 8_000, 3_600), "arm score above the trigger", &mut env);
    rejected(policy(250, 800, 500, 8_000, 3_600), "arm score under 300", &mut env);
    rejected(policy(600, 800, 150, 8_000, 3_600), "target under 200", &mut env);
    rejected(policy(600, 800, 500, 10_001, 3_600), "lend share over 100%", &mut env);
    rejected(policy(600, 800, 500, 8_000, 86_401), "sweep window over a day", &mut env);
    rejected(policy(600, 800, 750, 8_000, 3_600), "target too close to trigger", &mut env);
    rejected(policy(600, 800, 500, 8_000, 60), "sweep window under 5 minutes", &mut env);
    rejected(Policy { early_trigger: 2, ..policy(600, 800, 500, 8_000, 3_600) }, "early trigger is on or off", &mut env);
    rejected(Policy { lock_hours: 23, ..policy(600, 800, 500, 8_000, 3_600) }, "closed-period horizon under 24 hours", &mut env);
    rejected(Policy { lock_hours: 97, ..policy(600, 800, 500, 8_000, 3_600) }, "closed-period horizon over 96 hours", &mut env);
    let storm = |start: i64, end: i64| Policy { storm_start_ts: start, storm_end_ts: end, ..policy(600, 800, 500, 8_000, 3_600) };
    rejected(storm(2_000, 1_000), "an event that ends before it starts", &mut env);
    rejected(storm(0, 1_000), "an event without a start", &mut env);
    rejected(storm(1_000, 1_000 + 7 * 86_400 + 1), "an event longer than 7 days", &mut env);
    let ix = env.unliq.set_policy(
        &user,
        &Policy {
            early_trigger: 1,
            lock_hours: 48,
            cross_allowance: 100 * USDC,
            weekly_limit: 400 * USDC,
            storm_start_ts: 1_000,
            storm_end_ts: 1_000 + 7 * 86_400,
            ..policy(450, 500, 400, 5_000, 300)
        },
    );
    env.send_as_user(vec![ix]).expect("a policy with every field inside its bounds");
    let ledger = env.ledger();
    assert_eq!((ledger.arm_score, ledger.trigger_score, ledger.target_score, ledger.sweep_window_secs), (450, 500, 400, 300));
    assert_eq!((ledger.early_trigger, ledger.lock_hours, ledger.cross_allowance, ledger.lend_share_bps), (1, 48, 100 * USDC, 5_000));
    assert_eq!((ledger.weekly_limit, ledger.storm_start_ts, ledger.storm_end_ts), (400 * USDC, 1_000, 1_000 + 7 * 86_400));
}
