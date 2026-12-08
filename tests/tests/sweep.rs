/*! `observe` and `sweep`: free samples prove a safe window, then a keeper returns rescued money to the cross account (a closed
position settles at once), with the save fee on Unliq's money only, one tip to the window's keeper, and losses counted
against the weekly limit. */

use unliq::constants::{BPS, PYTH_RECEIVER_PROGRAM_ID, RESCUE_PACING_SECS, SAVE_FEE_BPS, USDC};
use unliq::error::UnliqError;
use unliq::instructions::tag;
use unliq_tests::client::{Policy, policy};
use unliq_tests::{
    BTC_ASSET_ID, Env, KeeperTarget, PROTECTED_SUBACCOUNT as SUB, SWEEP_TARGET_BPS, SWEEP_WINDOW_SECS as WINDOW, custom_error,
    expect_success, failing_program, failure_logs,
};
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;

/** A second keeper with a funded wallet and its own USDC account. */
fn second_keeper(env: &mut Env) -> (Keypair, Pubkey) {
    let keeper = Keypair::new();
    env.ctx.svm.airdrop(&keeper.pubkey(), 10_000_000_000).unwrap();
    let usdc = env.create_usdc_account(&keeper.pubkey());
    (keeper, usdc)
}

/** A sweep of the protected subaccount sent by `keeper`, which receives any tip in `keeper_usdc`. */
fn sweep_by(env: &Env, keeper: &Keypair, keeper_usdc: Pubkey, extras: Vec<AccountMeta>) -> Instruction {
    let target = KeeperTarget { keeper: keeper.pubkey(), keeper_usdc, owner: env.user.pubkey(), subaccount: SUB };
    env.unliq.keeper_instruction(tag::SWEEP, &target, extras, SWEEP_TARGET_BPS.to_le_bytes().to_vec())
}

/** Writes a Pyth receiver `PriceUpdateV2` account (fully verified) with `price` x 10^-8. */
fn write_pyth_price(env: &mut Env, address: Pubkey, price: i64, publish_time: i64) {
    let mut data = Vec::new();
    data.extend(unliq_tests::discriminant("account:PriceUpdateV2"));
    data.extend([0u8; 32]);
    data.push(1);
    data.extend([7u8; 32]);
    data.extend(price.to_le_bytes());
    data.extend(1_000u64.to_le_bytes());
    data.extend((-8i32).to_le_bytes());
    data.extend(publish_time.to_le_bytes());
    data.extend((publish_time - 1).to_le_bytes());
    data.extend(price.to_le_bytes());
    data.extend(1_000u64.to_le_bytes());
    data.extend(0u64.to_le_bytes());
    env.ctx
        .svm
        .set_account(
            address,
            solana_account::Account {
                lamports: 10_000_000,
                data,
                owner: Pubkey::new_from_array(PYTH_RECEIVER_PROGRAM_ID),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
}

#[test]
fn a_passing_sample_opens_a_window_and_the_sweep_returns_money_to_cross() {
    let mut env = Env::rescued_then_recovered();
    let drawn = env.unit(SUB).drawn;
    let keeper_before = env.token_amount(&env.keeper_usdc);

    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("first sample");
    let unit = env.unit(SUB);
    assert_ne!(unit.window_start_ts, 0, "a passing sample opens the window");
    assert_eq!(unit.last_sample_ts, env.now());
    env.warp(60);

    let result = env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]);
    assert_eq!(custom_error(&result), Some(UnliqError::SweepWindowIncomplete as u32), "{}", failure_logs(&result));

    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample right before the sweep");
    assert_eq!(env.token_amount(&env.keeper_usdc), keeper_before, "samples pay the keeper nothing; the window's sweep tip does");

    let result = env.send_as_keeper(vec![env.sweep_ix(1_000_000, Pubkey::default())]);
    assert!(
        matches!(custom_error(&result), Some(code) if code == UnliqError::SweepMovedTooMuch as u32 || code == UnliqError::SweepLeftScoreHigh as u32),
        "a sweep that would strip the position is refused: {}",
        failure_logs(&result)
    );

    let treasury_before = env.token_amount(&env.treasury_usdc);
    let cross_before = env.margin(0).collateral_quote_lots;
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "sweep");
    let moved = (env.margin(0).collateral_quote_lots - cross_before) as u64;
    let unit = env.unit(SUB);
    let ledger = env.ledger();
    assert!(moved > 0 && moved <= drawn + USDC, "moved {moved} of drawn {drawn}");
    assert_eq!(unit.drawn, drawn - moved.min(drawn), "drawn falls by exactly the amount swept");
    assert_eq!(ledger.on_venue, moved.min(drawn), "only rescued money is booked as Unliq's, never the owner's extra margin");
    assert_eq!(env.token_amount(&env.treasury_usdc) - treasury_before, moved.min(drawn) * SAVE_FEE_BPS / BPS, "0.5% save fee");
    assert!(env.score(SUB) <= 500);
}

#[test]
fn failing_samples_and_gaps_reset_the_window() {
    let mut env = Env::rescued_then_recovered();
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("sample");
    let opened = env.unit(SUB).window_start_ts;
    env.warp(unliq::constants::SAMPLE_GAP_LIMIT_SECS + 60);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("sample after a gap");
    assert!(env.unit(SUB).window_start_ts > opened, "a gap over 20 minutes restarts the window");

    env.move_score_into(450, 800);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("failing sample");
    assert_eq!(env.unit(SUB).window_start_ts, 0, "a failing sample closes the window");

    let result = env.send_as_keeper(vec![env.observe_ix(SUB, &[])]);
    assert_eq!(custom_error(&result), Some(UnliqError::AssetsIncomplete as u32), "the keeper must name every held asset");
}

#[test]
fn a_fresh_pyth_price_defers_a_sweep_and_a_stale_one_does_not() {
    let mut env = Env::rescued_then_recovered();
    let feed = Pubkey::new_unique();
    let user = env.user.pubkey();
    let ix = env.unliq.set_unit(&user, SUB, 450 * USDC, 0, Some((feed, BTC_ASSET_ID)));
    env.send_as_user(vec![ix]).expect("register the Pyth feed");
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");

    let now = env.now();
    write_pyth_price(&mut env, feed, 95_000 * 100_000_000, now);
    let result = env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, feed)]);
    assert_eq!(custom_error(&result), Some(UnliqError::SweepDeferredByPyth as u32), "Phoenix mark 5% above Pyth defers: {}", failure_logs(&result));

    write_pyth_price(&mut env, feed, 95_000 * 100_000_000, now - 600);
    env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, feed)]).expect("a stale Pyth price never blocks the sweep");
}

/** The keeper's target search starts at 1x (`highestWorkingTarget`); a 1x target, below the position's leverage, must get an
answer from Unliq's own rules, which steer the search, and never an error from Phoenix, which would end it. */
#[test]
fn a_one_x_sweep_target_gets_an_answer_from_unliqs_rules() {
    let mut env = Env::rescued_then_recovered();
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let result = env.send_as_keeper(vec![env.sweep_ix(10_000, Pubkey::default())]);
    if result.is_err() {
        assert_eq!(failing_program(&result), Some(env.unliq.program_id), "Unliq, not Phoenix, answers a 1x target: {}", failure_logs(&result));
    }
}

/** The veto never blocks on a stale price, but an account that is not the registered Pyth price fails the sweep. */
#[test]
fn an_unreadable_pyth_feed_fails_the_sweep() {
    let mut env = Env::rescued_then_recovered();
    let feed = Pubkey::new_unique();
    let user = env.user.pubkey();
    env.send_as_user(vec![env.unliq.set_unit(&user, SUB, 450 * USDC, 0, Some((feed, BTC_ASSET_ID)))]).expect("register the Pyth feed");
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");

    let result = env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::new_unique())]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountAddress as u32), "another account than the registered feed: {}", failure_logs(&result));
    env.ctx.svm.airdrop(&feed, 1_000_000).unwrap();
    let result = env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, feed)]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountOwner as u32), "a feed account Pyth does not own: {}", failure_logs(&result));
    let now = env.now();
    write_pyth_price(&mut env, feed, 95_000 * 100_000_000, now);
    env.write_account_bytes(&feed, 0, &[0; 8]);
    let result = env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, feed)]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountData as u32), "a feed that is not a price update: {}", failure_logs(&result));
}

#[test]
fn a_sweep_must_move_what_it_can_and_one_paid_sweep_closes_the_window() {
    let mut env = Env::rescued_then_recovered();
    env.send_as_user(vec![env.deposit_ix(0, 5 * USDC)]).expect("tip escrow top-up");
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let escrow = env.ledger().escrow;
    let mut target = 100_000;
    let mut refused_slices = 0;
    loop {
        assert!(target < 200_000, "no target was accepted");
        let result = env.send_as_keeper(vec![env.sweep_ix(target, Pubkey::default())]);
        if result.is_ok() {
            break;
        }
        if custom_error(&result) == Some(UnliqError::SweepNotFull as u32) {
            refused_slices += 1;
        }
        target += 100;
    }
    assert!(refused_slices > 0, "slices that left more withdrawable money and a score under 450 were refused");
    assert!(env.score(SUB) >= unliq::constants::SWEEP_FULL_SCORE, "the accepted sweep moved money up to the 450 floor");
    assert!(env.unit(SUB).drawn > 0, "this position could not return all of it in one window");
    let result = env.send_as_keeper(vec![env.sweep_ix(target + 100, Pubkey::default())]);
    assert_eq!(custom_error(&result), Some(UnliqError::SweepWindowIncomplete as u32), "a second slice needs a fresh window: {}", failure_logs(&result));
    assert_eq!(escrow - env.ledger().escrow, unliq::constants::TIP_BASE, "one sweep, one tip");
}

#[test]
fn the_cross_allowance_funds_first_and_is_never_charged_a_fee() {
    let allowance = 20 * USDC;
    let mut env = Env::protected_position(450 * USDC, 5_000, WINDOW);
    let user = env.user.pubkey();
    let ix = env.unliq.set_policy(&user, &Policy { cross_allowance: allowance, ..policy(600, 800, 500, 5_000, WINDOW) });
    env.send_as_user(vec![ix]).expect("allow 20 USDC of idle cross money");
    env.move_score_into(800, 950);
    let accounts = env.unliq.owner_accounts(&user);
    let cross = env.margin(0).collateral_quote_lots;
    let guard_usdc = env.token_amount(&accounts.guard_usdc);
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue");
    let drawn = env.unit(SUB).drawn;
    assert!(drawn > allowance, "this rescue needs more than the allowance ({drawn})");
    assert_eq!(cross - env.margin(0).collateral_quote_lots, allowance as i64, "the allowance is spent first");
    assert_eq!(env.ledger().cross_in_use, allowance);
    let tip = unliq::math::rescue_tip(drawn);
    assert_eq!(guard_usdc - env.token_amount(&accounts.guard_usdc), drawn - allowance + tip, "the reserve paid only the rest (plus the tip)");

    let treasury = env.token_amount(&env.treasury_usdc);
    env.send_as_user(vec![env.withdraw_ix(10 * USDC, 0)]).expect("withdraw while allowance money is in the position");
    assert_eq!(env.token_amount(&env.treasury_usdc), treasury, "the owner's own cross money is not counted as yield");

    env.set_btc_price(100_000.0);
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let drawn_before = env.unit(SUB).drawn;
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "sweep");
    let freed = drawn_before - env.unit(SUB).drawn;
    let ledger = env.ledger();
    let allowance_back = freed.min(allowance);
    assert_eq!(ledger.cross_in_use, allowance - allowance_back, "allowance money is counted back first");
    assert_eq!(ledger.on_venue, freed - allowance_back, "only Unliq's part is on-venue");
    let fee = (env.token_amount(&env.treasury_usdc) - treasury) + ledger.fees_owed;
    assert_eq!(fee, (freed - allowance_back) * SAVE_FEE_BPS / BPS, "the save fee is on Unliq's part only");
}

#[test]
fn a_frozen_treasury_defers_the_save_fee_instead_of_blocking_the_sweep() {
    let mut env = Env::rescued_then_recovered();
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let treasury = env.token_amount(&env.treasury_usdc);
    let drawn = env.unit(SUB).drawn;
    env.set_treasury_state(2);
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "sweep");
    let freed = drawn - env.unit(SUB).drawn;
    assert!(freed > 0);
    assert_eq!(env.ledger().fees_owed, freed * SAVE_FEE_BPS / BPS, "0.5% of the freed money is owed, not paid");
    assert_eq!(env.token_amount(&env.treasury_usdc), treasury, "nothing reached the frozen treasury");
}

#[test]
fn a_closed_position_settles_without_a_window_and_the_unit_can_close() {
    let mut env = Env::rescued_then_recovered();
    let user = env.user.pubkey();
    let drawn = env.unit(SUB).drawn;
    env.sell_btc_reduce_only(SUB, 150);
    assert_eq!(env.margin(SUB).position_count, 0, "the owner closed the rescued position");

    let cross_before = env.margin(0).collateral_quote_lots;
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "settle");
    let returned = (env.margin(0).collateral_quote_lots - cross_before) as u64;
    assert_eq!(env.unit(SUB).drawn, 0, "the drawn amount is released");
    assert!(returned >= drawn, "the settle moved all the idle collateral, Unliq's money included");
    assert_eq!(env.ledger().on_venue, drawn, "all of Unliq's money came back, so all of it is recorded as on-venue");
    env.send_as_user(vec![env.unliq.close_unit(&user, SUB)]).expect("the unit can now close");
}

/** Hawkeye counts a resting order as a position, so the settle, which moves the whole collateral, never runs while an order holds
any of it. No sample can be taken either, so the money stays drawn until the owner cancels the order or it fills. */
#[test]
fn a_closed_isolated_account_with_a_resting_order_does_not_settle() {
    let mut env = Env::rescued_then_recovered();
    env.sell_btc_reduce_only(SUB, 150);
    env.rest_btc_bid(SUB, 10);
    assert!(env.margin(SUB).position_count > 0, "Hawkeye counts the resting order");
    let result = env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]);
    assert_eq!(custom_error(&result), Some(UnliqError::SweepWindowIncomplete as u32), "no settle without a window: {}", failure_logs(&result));
    assert!(env.unit(SUB).drawn > 0, "nothing was booked");
    let result = env.send_as_keeper(vec![env.observe_btc_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::AssetNotHeld as u32), "a market with only an order holds no position: {}", failure_logs(&result));
    let result = env.send_as_keeper(vec![env.observe_ix(SUB, &[])]);
    assert_eq!(custom_error(&result), Some(UnliqError::AssetsIncomplete as u32), "yet Hawkeye counts it: {}", failure_logs(&result));
}

#[test]
fn money_that_does_not_come_back_counts_against_the_weekly_limit_for_seven_days() {
    let mut env = Env::rescued_then_recovered();
    let user = env.user.pubkey();
    let limit = 400 * USDC;
    let ix = env.unliq.set_policy(&user, &Policy { weekly_limit: limit, ..policy(600, 800, 500, 5_000, WINDOW) });
    env.send_as_user(vec![ix]).expect("a 400 USDC weekly limit");
    let drawn = env.unit(SUB).drawn;
    assert_eq!(env.ledger().weekly_headroom(env.now()), limit - drawn, "money in the position counts");

    env.sell_btc_reduce_only(SUB, 150);
    let idle = env.margin(SUB).collateral_quote_lots as u64;
    env.move_collateral_to_cross(SUB, idle);
    assert_eq!(env.margin(SUB).collateral_quote_lots, 0, "the owner took the closed subaccount's money");
    let principal = env.ledger().principal;
    let meta = expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "settle");
    let unliq_events = meta.logs.iter().filter(|log| log.starts_with("Program data: dW5saXE= ")).count();
    assert_eq!(unliq_events, 2, "a sweep event and a loss event (\"dW5saXE=\" is the base64 \"unliq\" tag)");
    assert_eq!(env.unit(SUB).drawn, 0);
    assert_eq!(env.ledger().principal, principal - drawn, "lost reserve money leaves principal, so it never offsets later yield");
    assert_eq!(env.ledger().weekly_headroom(env.now()), limit - drawn, "the drawn money became a loss, still counted");

    env.warp(6 * 86_400);
    assert_eq!(env.ledger().weekly_headroom(env.now()), limit - drawn, "six days later the loss still counts");
    env.warp(86_400);
    assert_eq!(env.ledger().weekly_headroom(env.now()), limit, "seven days later it no longer counts");
}

#[test]
fn a_later_rescue_uses_swept_cross_money_first() {
    let (mut env, on_venue) = Env::swept();

    env.warp(RESCUE_PACING_SECS + 1);
    env.move_score_into(800, 950);
    let cross = env.margin(0).collateral_quote_lots;
    let meta = expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue");
    assert!(meta.logs.iter().any(|log| log.contains("Phoenix Eternal: Transfer")), "the guard moved cross money into the child");
    let moved = cross - env.margin(0).collateral_quote_lots;
    assert!(moved > 0, "cross money funded the rescue");
    assert_eq!(on_venue - env.ledger().on_venue, moved as u64, "the on-venue record fell by what was moved");
}

/** A sweep of a rescue funded wholly from Jupiter Lend, so its save fee is owed; returns the fee and the treasury balance. */
fn save_fee_owed() -> (Env, u64, u64) {
    let mut env = Env::rescued_position(10_000, WINDOW);
    env.set_btc_price(100_000.0);
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let treasury_before = env.token_amount(&env.treasury_usdc);
    env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]).expect("sweep");
    let owed = env.ledger().fees_owed;
    assert!(owed > 0, "no instant money, so the fee is owed");
    assert_eq!(env.token_amount(&env.treasury_usdc), treasury_before);
    (env, owed, treasury_before)
}

#[test]
fn a_save_fee_owed_from_an_empty_instant_tier_is_paid_by_the_next_deposit() {
    let (mut env, owed, treasury_before) = save_fee_owed();
    env.send_as_user(vec![env.deposit_ix(10 * USDC, 0)]).expect("deposit");
    assert_eq!(env.ledger().fees_owed, 0);
    assert_eq!(env.token_amount(&env.treasury_usdc) - treasury_before, owed, "the owed fee reached the treasury");
}

#[test]
fn a_withdrawal_past_the_instant_tier_pays_owed_fees_from_jupiter_first() {
    let (mut env, owed, treasury_before) = save_fee_owed();
    let wallet_before = env.token_amount(&env.user_usdc);
    expect_success(env.send_as_user(vec![env.withdraw_ix(10 * USDC, 0)]), "withdraw");
    assert_eq!(env.ledger().fees_owed, 0, "the owed fee was taken from Jupiter Lend and paid");
    let treasury_gain = env.token_amount(&env.treasury_usdc) - treasury_before;
    assert!(treasury_gain >= owed, "the owed fee reached the treasury");
    let yield_fee = treasury_gain - owed;
    assert_eq!(env.token_amount(&env.user_usdc) - wallet_before, 10 * USDC - yield_fee, "the owner got the 10 USDC asked for, less only the yield fee");
}

/** The owner moves money out of the closed subaccount until only their own recorded collateral plus half the drawn money is left. */
#[test]
fn a_partial_return_pays_the_save_fee_on_what_came_back() {
    let mut env = Env::rescued_then_recovered();
    let unit = env.unit(SUB);
    let (drawn, owner_before) = (unit.drawn, u64::try_from(unit.collateral_before).expect("a recovered position's record is positive"));
    env.sell_btc_reduce_only(SUB, 150);
    let idle = env.margin(SUB).collateral_quote_lots as u64;
    let left_behind = drawn / 2;
    assert!(idle > owner_before + left_behind, "the closed subaccount holds {idle}");
    env.move_collateral_to_cross(SUB, idle - owner_before - left_behind);
    let (treasury, owed, principal) = (env.token_amount(&env.treasury_usdc), env.ledger().fees_owed, env.ledger().principal);
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "settle");
    let ledger = env.ledger();
    let fee = (env.token_amount(&env.treasury_usdc) - treasury) + (ledger.fees_owed - owed);
    assert_eq!(fee, left_behind * SAVE_FEE_BPS / BPS, "the save fee is charged on the money that came back");
    assert_eq!(ledger.on_venue, left_behind);
    assert_eq!(ledger.principal, principal - (drawn - left_behind), "only the lost part leaves principal");
}

#[test]
fn a_sweep_leaves_the_score_clearly_below_a_low_trigger() {
    let mut env = Env::rescued_then_recovered();
    let user = env.user.pubkey();
    let ix = env.unliq.set_policy(&user, &policy(450, 500, 400, 5_000, WINDOW));
    env.send_as_user(vec![ix]).expect("a 500 trigger");
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let (post_limit, _) = unliq::math::sweep_limits(500);
    let refusals = [UnliqError::SweepMovedNothing, UnliqError::SweepNotFull, UnliqError::SweepLeftScoreHigh, UnliqError::SweepMovedTooMuch].map(|error| error as u32);
    let mut target = 100_000;
    loop {
        assert!(target < 200_000, "no target was accepted");
        let result = env.send_as_keeper(vec![env.sweep_ix(target, Pubkey::default())]);
        if result.is_ok() {
            break;
        }
        assert!(custom_error(&result).is_some_and(|code| refusals.contains(&code)), "{}", failure_logs(&result));
        target += 100;
    }
    let score = env.score(SUB);
    assert!(score <= post_limit, "score {score} stays {} below the 500 trigger", 500 - post_limit);
}

/** Protects the cross account (subaccount 0) with a 100 USDC limit and writes 10 USDC of Unliq money drawn into its unit, with
`collateral_before` as its record, booked in the ledger; `allowance` is the owner's idle cross money a rescue may use first. */
fn stage_cross_draw(env: &mut Env, allowance: u64, collateral_before: i64) {
    let user = env.user.pubkey();
    if allowance > 0 {
        let ix = env.unliq.set_policy(&user, &Policy { cross_allowance: allowance, ..policy(600, 800, 500, 5_000, WINDOW) });
        env.send_as_user(vec![ix]).expect("allow idle cross money");
    }
    env.send_as_user(vec![env.unliq.set_unit(&user, 0, 100 * USDC, 0, None)]).expect("protect the cross account");
    let mut unit = env.unit(0);
    (unit.drawn, unit.collateral_before) = (10 * USDC, collateral_before);
    env.write_unit(0, &unit);
    let mut ledger = env.ledger();
    ledger.drawn_total += 10 * USDC;
    env.write_ledger(&ledger);
}

/** A protected cross account holding a BTC position, with 10 USDC of Unliq money drawn and booked in the ledger. */
fn cross_unit_with_a_position() -> Env {
    let mut env = Env::protected_position(450 * USDC, 5_000, WINDOW);
    stage_cross_draw(&mut env, 0, 0);
    env.buy_btc(0, 10);
    assert!(env.margin(0).position_count > 0, "the cross account holds a position");
    env
}

#[test]
fn a_cross_account_unit_settles_only_once_its_positions_are_closed() {
    let mut env = cross_unit_with_a_position();
    let result = env.send_as_keeper(vec![env.subaccount_sweep_ix(0, SWEEP_TARGET_BPS, Pubkey::default())]);
    assert_eq!(custom_error(&result), Some(UnliqError::CrossUnitSettlesWhenClosed as u32), "{}", failure_logs(&result));

    env.sell_btc_reduce_only(0, 10);
    expect_success(env.send_as_keeper(vec![env.subaccount_sweep_ix(0, SWEEP_TARGET_BPS, Pubkey::default())]), "settle once closed");
    assert_eq!(env.unit(0).drawn, 0, "the closed cross account's unit is settled");
}

/** Only 4 of Unliq's 10 USDC remain above the owner's own collateral from before the draw (staged by writing
`collateral_before`): the settle books 4 as returned and 6 as lost, and charges no save fee on the owner's own money. */
#[test]
fn a_cross_account_settle_counts_only_money_above_the_owners_own() {
    let mut env = cross_unit_with_a_position();
    env.sell_btc_reduce_only(0, 10);
    let margin = env.margin(0);
    assert_eq!(margin.position_count, 0, "the cross account's position is closed");
    let idle = margin.collateral_quote_lots;
    assert!(idle > 4 * USDC as i64, "the cross account holds the owner's money");
    let mut unit = env.unit(0);
    unit.collateral_before = idle - 4 * USDC as i64;
    env.write_unit(0, &unit);
    let before = env.ledger();

    expect_success(env.send_as_keeper(vec![env.subaccount_sweep_ix(0, SWEEP_TARGET_BPS, Pubkey::default())]), "settle the cross unit");
    let after = env.ledger();
    assert_eq!(after.on_venue - before.on_venue, 4 * USDC, "only money above the owner's own counts as Unliq's");
    assert_eq!(before.principal - after.principal, 6 * USDC, "the rest is booked as Unliq's loss");
    assert_eq!(after.drawn_total, before.drawn_total - 10 * USDC, "the unit's draw is settled");
    let unit = env.unit(0);
    assert_eq!((unit.drawn, unit.collateral_before), (0, 0), "the settled unit keeps no starting collateral");
}

#[test]
fn allowance_money_is_counted_back_only_by_the_unit_that_used_it() {
    const OTHER: u8 = 2;
    let allowance = 20 * USDC;
    let mut env = Env::protected_position(450 * USDC, 5_000, WINDOW);
    let user = env.user.pubkey();
    let ix = env.unliq.set_policy(&user, &Policy { cross_allowance: allowance, ..policy(600, 800, 500, 5_000, WINDOW) });
    env.send_as_user(vec![ix]).expect("allow 20 USDC of idle cross money");
    env.open_isolated_btc_long(OTHER, 100 * USDC, 150);
    env.send_as_user(vec![env.unliq.set_unit(&user, OTHER, 450 * USDC, 0, None)]).expect("protect subaccount 2");
    env.move_score_into(800, 950);
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue 1");
    assert_eq!(env.unit(SUB).allowance_in_use, allowance, "subaccount 1 spent the whole allowance");
    let rescue_other = env.subaccount_rescue_ix(OTHER);
    expect_success(env.send_as_keeper(vec![rescue_other]), "rescue 2");
    assert_eq!(env.unit(OTHER).allowance_in_use, 0, "subaccount 2 was funded from the reserve");

    env.sell_btc_reduce_only(OTHER, 150);
    let settle = env.subaccount_sweep_ix(OTHER, SWEEP_TARGET_BPS, Pubkey::default());
    expect_success(env.send_as_keeper(vec![settle]), "settle 2");
    assert_eq!(env.ledger().cross_in_use, allowance, "subaccount 2's return is not counted as allowance money");
    assert_eq!(env.unit(SUB).allowance_in_use, allowance);
}

#[test]
fn one_sample_cannot_prove_a_window() {
    let mut env = Env::rescued_then_recovered();
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("the sample that opens the window");
    env.warp(WINDOW as i64 + 60);
    let result = env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]);
    assert_eq!(custom_error(&result), Some(UnliqError::SweepWindowIncomplete as u32), "a window needs a passing sample at its end too: {}", failure_logs(&result));
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("the sample that closes the window");
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "sweep");
}

#[test]
fn samples_are_free_and_fifteen_minute_spacing_keeps_the_window() {
    const HOUR: u32 = 3_600;
    let mut env = Env::rescued_position(5_000, HOUR);
    env.set_btc_price(100_000.0);
    let escrow = env.ledger().escrow;
    let keeper = env.token_amount(&env.keeper_usdc);
    env.observe_every(900, HOUR as i64);
    assert_eq!(env.ledger().escrow, escrow, "samples take nothing from the owner's tip escrow");
    assert_eq!(env.token_amount(&env.keeper_usdc), keeper, "samples pay the keeper nothing");
    let unit = env.unit(SUB);
    assert_eq!(Pubkey::new_from_array(unit.window_keeper_usdc), env.keeper_usdc, "the window's first sample records its keeper");
    assert!(unit.last_sample_ts - unit.window_start_ts >= HOUR as i64, "15-minute samples kept one window open for the whole hour");
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "sweep");
    assert_eq!(env.token_amount(&env.keeper_usdc) - keeper, unliq::constants::TIP_BASE, "the window's keeper earns the one sweep tip");
}

#[test]
fn the_sweep_tip_goes_to_the_keeper_that_started_the_window() {
    let mut env = Env::rescued_then_recovered();
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let (other, other_usdc) = second_keeper(&mut env);
    let window_keeper = env.token_amount(&env.keeper_usdc);
    let sweep = sweep_by(&env, &other, other_usdc, env.sweep_extras(SUB, Pubkey::default()));
    expect_success(env.send(vec![sweep], &[&other]), "sweep");
    assert_eq!(env.token_amount(&env.keeper_usdc) - window_keeper, unliq::constants::TIP_BASE, "the keeper that kept the window is paid");
    assert_eq!(env.token_amount(&other_usdc), 0, "the keeper that only sent the sweep earns nothing");
}

#[test]
fn a_sweep_naming_another_window_keeper_is_refused() {
    let mut env = Env::rescued_then_recovered();
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let (other, other_usdc) = second_keeper(&mut env);
    let mut extras = env.sweep_extras(SUB, Pubkey::default());
    extras[3] = AccountMeta::new(other_usdc, false);
    let sweep = sweep_by(&env, &other, other_usdc, extras);
    let result = env.send(vec![sweep], &[&other]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountAddress as u32), "{}", failure_logs(&result));
}

/** Freezes the window keeper's USDC account by setting its token-account state byte (offset 108) to 2. */
#[test]
fn an_unusable_window_keeper_account_does_not_block_the_sweep() {
    let mut env = Env::rescued_then_recovered();
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let frozen = env.keeper_usdc;
    env.write_account_bytes(&frozen, 108, &[2]);
    let (other, other_usdc) = second_keeper(&mut env);
    let sweep = sweep_by(&env, &other, other_usdc, env.sweep_extras(SUB, Pubkey::default()));
    expect_success(env.send(vec![sweep], &[&other]), "sweep");
    assert_eq!(env.token_amount(&other_usdc), unliq::constants::TIP_BASE, "a frozen window keeper account passes the tip to the sweeping keeper");
}

/** A rescue records the subaccount's effective collateral, so the loss already open when it arrives stays the owner's: closing
the position right after the rescue returns all of Unliq's money and books no loss. */
#[test]
fn a_rescue_leaves_the_loss_already_open_with_the_owner() {
    let mut env = Env::protected_position(450 * USDC, 5_000, WINDOW);
    env.move_score_into(800, 950);
    let before = env.margin(SUB);
    assert!(before.effective_collateral_quote_lots < before.collateral_quote_lots, "the position carries an open loss");
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue");
    let unit = env.unit(SUB);
    assert_eq!(unit.collateral_before, before.effective_collateral_quote_lots, "the record is the effective collateral");

    let ledger_before = env.ledger();
    env.sell_btc_reduce_only(SUB, 150);
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "settle");
    let ledger = env.ledger();
    assert_eq!(ledger.on_venue - ledger_before.on_venue, unit.drawn, "all of Unliq's money came back");
    assert_eq!(ledger.principal, ledger_before.principal, "no loss was booked");
}

/** On an isolated subaccount too, only collateral above the owner's record counts as Unliq's (staged by writing
`collateral_before`): 4 USDC of the drawn money comes back and the rest is booked as Unliq's loss. */
#[test]
fn an_isolated_settle_counts_only_money_above_the_owners_own() {
    let mut env = Env::rescued_then_recovered();
    env.sell_btc_reduce_only(SUB, 150);
    let idle = env.margin(SUB).collateral_quote_lots;
    let mut unit = env.unit(SUB);
    unit.collateral_before = idle - 4 * USDC as i64;
    env.write_unit(SUB, &unit);
    let before = env.ledger();

    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "settle");
    let after = env.ledger();
    assert_eq!(after.on_venue - before.on_venue, 4 * USDC, "only money above the owner's own counts as Unliq's");
    assert_eq!(before.principal - after.principal, unit.drawn - 4 * USDC, "Unliq's money absorbs the loss first");
}

/** A cross unit whose record (5 USDC) is smaller than the 20 USDC another unit's rescue takes from the cross account: the record
goes below zero by what the rescue moved out and comes back up by what the sweep moved back in. */
#[test]
fn the_cross_units_record_can_go_below_zero_and_back() {
    let allowance = 20 * USDC;
    let mut env = Env::protected_position(450 * USDC, 5_000, WINDOW);
    stage_cross_draw(&mut env, allowance, 5 * USDC as i64);

    env.move_score_into(800, 950);
    let cross = env.margin(0).collateral_quote_lots;
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue funded from the cross allowance first");
    let moved_out = cross - env.margin(0).collateral_quote_lots;
    assert_eq!(moved_out, allowance as i64);
    assert_eq!(env.unit(0).collateral_before, -15 * USDC as i64, "taking 20 USDC from a 5 USDC record goes below zero");

    env.set_btc_price(100_000.0);
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let cross = env.margin(0).collateral_quote_lots;
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "sweep");
    let moved_in = env.margin(0).collateral_quote_lots - cross;
    assert_eq!(env.unit(0).collateral_before, 5 * USDC as i64 - moved_out + moved_in, "the record follows every move exactly");
}

/** While the cross unit has money drawn, money that rescue, sweep and relend move out of or into the cross account moves its
record by the same amount, so it never counts as the cross unit's gain or loss; any other account in its place is refused. */
#[test]
fn the_cross_units_record_follows_money_other_instructions_move() {
    let allowance = 20 * USDC;
    let mut env = Env::protected_position(450 * USDC, 5_000, WINDOW);
    let user = env.user.pubkey();
    stage_cross_draw(&mut env, allowance, 1_000 * USDC as i64);
    env.move_score_into(800, 950);

    let wrong = env.keeper_ix(tag::RESCUE, SUB, vec![AccountMeta::new(env.unliq.unit(&user, SUB), false)], vec![]);
    let result = env.send_as_keeper(vec![wrong]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountAddress as u32), "only the cross unit's address: {}", failure_logs(&result));

    let cross = env.margin(0).collateral_quote_lots;
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue funded from the cross allowance first");
    let moved_out = cross - env.margin(0).collateral_quote_lots;
    assert_eq!(moved_out, allowance as i64);
    assert_eq!(env.unit(0).collateral_before, 1_000 * USDC as i64 - moved_out, "money taken from cross lowers the record");

    env.set_btc_price(100_000.0);
    env.observe_for(WINDOW as i64);
    env.send_as_keeper(vec![env.observe_btc_ix()]).expect("fresh sample");
    let (cross, record) = (env.margin(0).collateral_quote_lots, env.unit(0).collateral_before);
    expect_success(env.send_as_keeper(vec![env.sweep_ix(SWEEP_TARGET_BPS, Pubkey::default())]), "sweep");
    let moved_in = env.margin(0).collateral_quote_lots - cross;
    assert!(moved_in > 0, "the sweep returned money to cross");
    assert_eq!(env.unit(0).collateral_before, record + moved_in, "money swept into cross raises the record");

    env.set_withdraw_limits(2_000_000 * USDC, 500_000);
    let (cross, record, on_venue) = (env.margin(0).collateral_quote_lots, env.unit(0).collateral_before, env.ledger().on_venue);
    expect_success(env.send_as_user(env.unliq.relend_instructions(&user, on_venue)), "relend");
    let relent = cross - env.margin(0).collateral_quote_lots;
    assert_eq!(env.unit(0).collateral_before, record - relent, "money re-lent out of cross lowers the record");
}
