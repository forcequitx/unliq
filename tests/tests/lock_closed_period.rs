/*! `lock_closed_period`: during a market's closed period the program deposits enough to survive the reopening price band
and the owner's horizon of funding; it refuses outside a closed period and once the position is locked. */

use unliq::constants::{BPS, BPS_PER_SCORE_POINT, DEFAULT_LOCK_HOURS, LOCK_EXTRA_BAND_BPS, LOCK_TARGET_SCORE, RESCUE_PACING_SECS, SCORE_SCALE, TIP_BASE, USDC};
use unliq::error::UnliqError;
use unliq::instructions::tag;
use unliq::math::{LockLeg, lock_deposit};
use unliq_tests::client::{Policy, asset_payload, policy};
use unliq_tests::{BTC_ASSET_ID, Env, PROTECTED_SUBACCOUNT as SUB, btc_metadata, custom_error, expect_success, failure_logs, field_offset, phoenix_trader};
use solana_signer::Signer;

/** Puts BTC into a closed period: the after-hours flag, a last known index price and a price radius of `radius_bps`. */
fn close_btc_market(env: &mut Env, index_ticks: u64, radius_bps: u64) {
    let address = env.unliq.phoenix.perp_asset_map;
    let mut account = env.ctx.svm.get_account(&address).unwrap();
    let flags = field_offset(&account.data, 1, 0b0101, |metadata| metadata.asset_flags().bits as u64);
    let index = field_offset(&account.data, 8, 0x1122_3344_5566, |metadata| metadata.last_known_index_price().map_or(0, |ticks| ticks.as_inner()));
    let radius = field_offset(&account.data, 2, 0x0bcd, |metadata| metadata.commodities_after_hours_radius_bps().as_inner());
    account.data[flags] |= 1 << 2;
    account.data[index..index + 8].copy_from_slice(&index_ticks.to_le_bytes());
    account.data[radius..radius + 2].copy_from_slice(&(radius_bps as u16).to_le_bytes());
    env.ctx.svm.set_account(address, account).unwrap();
    let metadata = btc_metadata(&env.ctx.svm.get_account(&address).unwrap().data);
    assert!(metadata.asset_flags().is_commodities_after_hours);
    assert_eq!(metadata.last_known_index_price().map(|ticks| ticks.as_inner()), Some(index_ticks));
}

fn lock_ix(env: &Env) -> solana_instruction::Instruction {
    env.keeper_ix(tag::LOCK_CLOSED_PERIOD, SUB, vec![env.unliq.cross_unit_meta(&env.user.pubkey())], asset_payload(&[BTC_ASSET_ID]))
}

#[test]
fn lock_requires_a_closed_period() {
    let mut env = Env::protected_position(450 * USDC, 5_000, 3_600);
    let result = env.send_as_keeper(vec![lock_ix(&env)]);
    assert_eq!(custom_error(&result), Some(UnliqError::LockNotClosedPeriod as u32), "{}", failure_logs(&result));
}

/** Puts BTC into a closed period around an index of `index_usd`, with a 10% price radius. */
fn close_btc_market_at(env: &mut Env, index_usd: f64) -> u64 {
    let market = env.ctx.market("BTC");
    let quote_decimals = env.ctx.fixture_mint("fakeUsdc").decimals;
    let index_ticks = market.price_usd_to_ticks(index_usd, quote_decimals);
    close_btc_market(env, index_ticks, 1_000);
    index_ticks
}

/** Closes the BTC market around a $100,000 index and returns the deposit the program should make for `lock_hours` of funding,
and the price band it covers in basis points. */
fn close_market_and_expected_lock_deposit(env: &mut Env, lock_hours: u64) -> (u64, u64) {
    let index_ticks = close_btc_market_at(env, 100_000.0);

    let margin = env.margin(SUB);
    let metadata = btc_metadata(&env.ctx.svm.get_account(&env.unliq.phoenix.perp_asset_map).unwrap().data);
    let leg = {
        use phoenix_rise_ix::hawkeye::{HawkeyeReturnData, create_hawkeye_view_margin_for_asset_ix, decode_hawkeye_return_data};
        let accounts = env.hawkeye_accounts(phoenix_trader(&env.user.pubkey(), SUB));
        let meta = env.send_as_keeper(vec![create_hawkeye_view_margin_for_asset_ix(accounts, BTC_ASSET_ID).into()]).expect("view asset");
        let HawkeyeReturnData::Asset(asset) = decode_hawkeye_return_data(&meta.return_data.data).unwrap() else { panic!("asset view") };
        let tiers = metadata.risk_params().leverage_tiers;
        let leverage = tiers
            .iter()
            .find(|tier| tier.max_leverage.as_inner() > 0 && asset.base_lots.unsigned_abs() <= tier.upper_bound_size.as_inner())
            .map(|tier| tier.max_leverage.as_inner())
            .unwrap_or(1);
        LockLeg {
            base_lots: asset.base_lots,
            mark_ticks: asset.mark_price_ticks,
            index_ticks,
            tick_size: metadata.static_market_params().tick_size.as_inner() as u64,
            maintenance: asset.maintenance_margin_quote_lots,
            band_bps: 1_000u64.max(BPS.div_ceil(leverage)) + LOCK_EXTRA_BAND_BPS,
            max_funding_per_lot: (metadata.funding_accumulator().max_funding_rate.as_inner() as i64).unsigned_abs(),
        }
    };
    let tolerance = metadata.risk_params().liquidation_margin_tolerance_bps as u64;
    let deposit = lock_deposit(margin.effective_collateral_quote_lots, &[leg], LOCK_TARGET_SCORE - tolerance / BPS_PER_SCORE_POINT, lock_hours).expect("the leg has a mark price");
    (deposit, leg.band_bps)
}

#[test]
fn lock_deposits_enough_to_survive_the_band_edge_and_72_hours_of_funding() {
    let mut env = Env::protected_position(450 * USDC, 5_000, 3_600);
    let (expected, band_bps) = close_market_and_expected_lock_deposit(&mut env, DEFAULT_LOCK_HOURS as u64);
    assert!(expected > 0, "a 10% band on a 15x position needs more collateral");

    let keeper_before = env.token_amount(&env.keeper_usdc);
    expect_success(env.send_as_keeper(vec![lock_ix(&env)]), "lock");
    assert_eq!(env.unit(SUB).drawn, expected, "the program deposits exactly the computed lock amount");
    assert_eq!(env.token_amount(&env.keeper_usdc) - keeper_before, TIP_BASE);

    let result = env.send_as_keeper(vec![lock_ix(&env)]);
    assert_eq!(custom_error(&result), Some(UnliqError::NothingToLock as u32), "already locked: {}", failure_logs(&result));

    env.set_btc_price(100_000.0 * (BPS - band_bps) as f64 / BPS as f64);
    assert!(env.score(SUB) < SCORE_SCALE, "at the band edge the locked position is not liquidatable (score {})", env.score(SUB));
}

#[test]
fn a_second_lock_waits_out_the_pacing_gap() {
    let mut env = Env::protected_position(450 * USDC, 5_000, 3_600);
    close_market_and_expected_lock_deposit(&mut env, DEFAULT_LOCK_HOURS as u64);
    expect_success(env.send_as_keeper(vec![lock_ix(&env)]), "first lock");
    let drawn = env.unit(SUB).drawn;

    close_btc_market_at(&mut env, 97_000.0);
    let result = env.send_as_keeper(vec![lock_ix(&env)]);
    assert_eq!(custom_error(&result), Some(UnliqError::RescuePaced as u32), "a lower index needs more, but not within 10 minutes: {}", failure_logs(&result));

    env.warp(RESCUE_PACING_SECS + 1);
    close_btc_market_at(&mut env, 97_000.0);
    expect_success(env.send_as_keeper(vec![lock_ix(&env)]), "the lock after the pacing gap");
    assert!(env.unit(SUB).drawn > drawn, "the second lock added to the first");
}

#[test]
fn an_owner_set_48_hour_horizon_locks_less_than_72() {
    let mut env = Env::protected_position(450 * USDC, 5_000, 3_600);
    let user = env.user.pubkey();
    let ix = env.unliq.set_policy(&user, &Policy { lock_hours: 48, ..policy(600, 800, 500, 5_000, 3_600) });
    env.send_as_user(vec![ix]).expect("a normal-weekend horizon");
    let ix = env.unliq.set_unit(&user, SUB, 600 * USDC, 0, None);
    env.send_as_user(vec![ix]).expect("a limit above both lock amounts");
    let (weekend, _) = close_market_and_expected_lock_deposit(&mut env, 48);
    let (holiday, _) = close_market_and_expected_lock_deposit(&mut env, 72);
    assert!(weekend > 0 && weekend < holiday, "48 h {weekend} < 72 h {holiday}");
    expect_success(env.send_as_keeper(vec![lock_ix(&env)]), "lock");
    assert_eq!(env.unit(SUB).drawn, weekend, "the program used the owner's 48 hours");
}
