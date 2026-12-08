/*! `rescue`: past the trigger (or the early trigger) a keeper funds the position from the reserve, Jupiter Lend through
Ember into Phoenix, in one transaction, within the cap, other units' pins, pacing, Jupiter's limits and the owner's Phoenix
permission, and only with the owner's own accounts. */

use unliq::constants::{HAWKEYE_PROGRAM_ID, RESCUE_PACING_SECS, USDC};
use unliq::error::UnliqError;
use unliq_tests::client::{Policy, policy};
use unliq_tests::{Env, PROTECTED_SUBACCOUNT as SUB, custom_error, expect_success, failing_program, failure_logs, phoenix_trader};
use solana_instruction::AccountMeta;
use solana_pubkey::Pubkey;
use solana_signer::Signer;

/** Sets the BTC price 15% of the way from the protected position's liquidation price to $100,000; returns that liquidation price. */
fn move_price_past_trigger(env: &mut Env) -> f64 {
    let liquidation = env.liquidation_price_usd(SUB);
    env.set_btc_price(liquidation + 0.15 * (100_000.0 - liquidation));
    liquidation
}

/** Moves the price past the trigger and asserts the protected score is at least the default trigger of 800. */
fn move_score_past_trigger(env: &mut Env) {
    move_price_past_trigger(env);
    assert!(env.score(SUB) >= 800);
}

#[test]
fn rescue_funds_from_jupiter_lend_through_ember_into_phoenix_in_one_transaction() {
    let mut env = Env::lend_only_position(450 * USDC);
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    assert_eq!(env.token_amount(&accounts.guard_usdc), USDC, "only the escrow is instant");

    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::BelowTrigger as u32), "healthy position: {}", failure_logs(&result));

    let liquidation_before = move_price_past_trigger(&mut env);
    let score_before = env.score(SUB);
    assert!(score_before >= 800, "score {score_before} should be past the trigger");

    let size = env.v1_transaction_size(&[env.rescue_ix()], &env.keeper.pubkey());
    assert!(size <= 4_096, "the full rescue fits one v1 transaction: {size} bytes");

    let keeper_before = env.token_amount(&env.keeper_usdc);
    let meta = expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue failed");
    assert!(meta.logs.iter().any(|log| log.contains("jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9 invoke [2]")), "Jupiter Lend withdraw ran inside the rescue");
    assert!(meta.logs.iter().any(|log| log.contains("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy invoke [2]")), "Ember wrap ran inside the rescue");

    let unit = env.unit(SUB);
    let ledger = env.ledger();
    assert!(unit.drawn >= USDC && unit.drawn.is_multiple_of(USDC), "drawn {} is whole USDC", unit.drawn);
    assert_eq!(ledger.drawn_total, unit.drawn);
    assert_eq!(ledger.rescues, 1);
    let score_after = env.score(SUB);
    assert!(score_after <= 505, "rescue brings the score to the 500 target: {score_after}");
    let tip = env.token_amount(&env.keeper_usdc) - keeper_before;
    assert_eq!(tip, unliq::math::rescue_tip(unit.drawn).min(USDC), "keeper paid from the owner's escrow");

    let liquidation_after = env.liquidation_price_usd(SUB);
    assert!(liquidation_after < liquidation_before - 1_000.0, "liquidation {liquidation_before:.0} -> {liquidation_after:.0}");
    env.set_btc_price((liquidation_before + liquidation_after) / 2.0);
    let margin = env.margin(SUB);
    assert_eq!(margin.is_liquidatable, 0, "survives a price below its original liquidation price");
    assert_eq!(margin.position_count, 1);
}

#[test]
fn a_drained_jupiter_vault_shrinks_the_rescue_without_delaying_the_next_one() {
    let mut env = Env::lend_only_position(450 * USDC);
    move_score_past_trigger(&mut env);
    let score_before = env.score(SUB);
    let vault = env.unliq.jupiter.vault;
    let vault_balance = env.token_amount(&vault);
    env.set_token_amount(&vault, 10 * USDC);
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue");
    assert_eq!(env.unit(SUB).drawn, 10 * USDC, "the rescue used all Jupiter could pay");
    assert!(env.score(SUB) < score_before, "a smaller rescue still helps");
    assert_eq!(env.unit(SUB).last_rescue_ts, 0, "a rescue short of its target does not start the pacing gap");

    env.set_token_amount(&vault, vault_balance);
    env.move_score_into(800, 950);
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "follow-up rescue");
    assert!(env.unit(SUB).drawn > 10 * USDC, "the full rescue ran without waiting");
    assert_ne!(env.unit(SUB).last_rescue_ts, 0, "a rescue that reaches its target starts the pacing gap");
}

#[test]
fn jupiters_withdrawal_limit_shrinks_the_rescue_instead_of_failing_it() {
    use unliq::constants::{SUPPLY_POSITION_AMOUNT_OFFSET, SUPPLY_POSITION_LIMIT_OFFSET, SUPPLY_POSITION_STATUS_OFFSET};
    let mut env = Env::lend_only_position(450 * USDC);
    move_score_past_trigger(&mut env);
    let position = env.unliq.jupiter.supply_position;
    let data = env.ctx.svm.get_account(&position).unwrap().data;
    let supply = data[SUPPLY_POSITION_AMOUNT_OFFSET..SUPPLY_POSITION_AMOUNT_OFFSET + 8].to_vec();
    env.write_account_bytes(&position, SUPPLY_POSITION_LIMIT_OFFSET, &supply);
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::NothingToDraw as u32), "a withdrawal limit at the full supply leaves nothing to draw: {}", failure_logs(&result));

    env.write_account_bytes(&position, SUPPLY_POSITION_STATUS_OFFSET, &[1]);
    env.write_account_bytes(&position, SUPPLY_POSITION_LIMIT_OFFSET, &0u64.to_le_bytes());
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::NothingToDraw as u32), "a paused supply position leaves nothing to draw: {}", failure_logs(&result));
    assert_eq!(env.unit(SUB).drawn, 0);

    env.write_account_bytes(&position, SUPPLY_POSITION_STATUS_OFFSET, &[0]);
    let limit = u64::from_le_bytes(supply.try_into().unwrap()) - 10 * USDC;
    env.write_account_bytes(&position, SUPPLY_POSITION_LIMIT_OFFSET, &limit.to_le_bytes());
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "rescue");
    assert_eq!(env.unit(SUB).drawn, 10 * USDC, "the rescue shrank to the 10 USDC above Jupiter's withdrawal limit");
}

#[test]
fn a_dust_donation_cannot_buy_a_paid_rescue() {
    let mut env = Env::lend_only_position(450 * USDC);
    move_score_past_trigger(&mut env);
    let vault = env.unliq.jupiter.vault;
    env.set_token_amount(&vault, 0);
    let guard_usdc = env.unliq.owner_accounts(&env.user.pubkey()).guard_usdc;
    let escrow = env.ledger().escrow;
    env.set_token_amount(&guard_usdc, escrow + USDC / 2);
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::NothingToDraw as u32), "half a USDC of reachable money is no rescue: {}", failure_logs(&result));
    assert_eq!(env.ledger().escrow, escrow, "no tip was paid");
}

#[test]
fn a_substituted_jupiter_vault_is_rejected() {
    let mut env = Env::lend_only_position(450 * USDC);
    move_score_past_trigger(&mut env);
    let fake_vault = Pubkey::new_unique();
    let liquidity = env.unliq.jupiter.liquidity;
    env.create_usdc_token_account(&fake_vault, &liquidity, USDC);
    let mut ix = env.rescue_ix();
    let index = ix.accounts.iter().position(|meta| meta.pubkey == env.unliq.jupiter.vault).expect("vault in the Jupiter block");
    ix.accounts[index] = AccountMeta::new(fake_vault, false);
    let result = env.send_as_keeper(vec![ix]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountAddress as u32), "{}", failure_logs(&result));
}

/** Uses the risk factors of SOL and most mainnet markets (5,000 maintenance, 7,500 cancel bps), which put Phoenix's cancel tier below
the 800 trigger. */
#[test]
fn the_early_trigger_rescues_before_phoenix_cancels_orders() {
    let mut env = Env::lend_only_position(450 * USDC);
    env.set_btc_risk_factors(5_000, 7_500);
    let margin = env.margin(SUB);
    let early = unliq::math::effective_trigger(800, 500, true, margin.maintenance_margin_quote_lots, margin.cancel_margin_quote_lots);
    assert!(early < 800, "with a 75% cancel factor the cancel tier sits below 800 (trigger {early})");
    env.move_score_into(early, 800);
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::BelowTrigger as u32), "off by default: {}", failure_logs(&result));

    let user = env.user.pubkey();
    let ix = env.unliq.set_policy(&user, &Policy { early_trigger: 1, ..policy(600, 800, 500, 10_000, 3_600) });
    env.send_as_user(vec![ix]).expect("turn the early trigger on");
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "early rescue");
    assert!(env.unit(SUB).drawn > 0);
    assert!(env.score(SUB) <= 505);
}

#[test]
fn a_rescue_that_reaches_its_target_blocks_the_next_for_ten_minutes() {
    let mut env = Env::lend_only_position(450 * USDC);
    move_score_past_trigger(&mut env);
    env.send_as_keeper(vec![env.rescue_ix()]).expect("first rescue");
    assert_ne!(env.unit(SUB).last_rescue_ts, 0);

    env.move_score_into(800, 900);
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::RescuePaced as u32), "{}", failure_logs(&result));

    env.warp(RESCUE_PACING_SECS + 1);
    env.move_score_into(800, 900);
    expect_success(env.send_as_keeper(vec![env.rescue_ix()]), "second rescue after pacing");
}

#[test]
fn the_cap_stops_rescues() {
    let mut env = Env::lend_only_position(10 * USDC);
    move_score_past_trigger(&mut env);
    env.send_as_keeper(vec![env.rescue_ix()]).expect("first rescue");
    assert_eq!(env.unit(SUB).drawn, 10 * USDC, "the rescue stops at the cap");
    env.move_score_into(800, 900);
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    assert_eq!(custom_error(&result), Some(UnliqError::NothingToDraw as u32), "cap already spent: {}", failure_logs(&result));
}

/** Either outcome proves the pin held: at most the 10 USDC left unpinned is drawn, or the rescue is refused with
`RescueNotUseful` because that much cannot bring the score under the program's useful limit. */
#[test]
fn other_units_pins_are_never_drawn() {
    let mut env = Env::lend_only_position(450 * USDC);
    let user = env.user.pubkey();
    let pin_other = env.unliq.set_unit(&user, 2, 450 * USDC, 590 * USDC, None);
    env.send_as_user(vec![pin_other]).expect("pin 590 for subaccount 2");
    move_price_past_trigger(&mut env);
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    match custom_error(&result) {
        Some(code) => assert_eq!(code, UnliqError::RescueNotUseful as u32, "{}", failure_logs(&result)),
        None => {
            result.expect("rescue");
            assert!(env.unit(SUB).drawn <= 10 * USDC, "only the unpinned 10 USDC may be drawn: {}", env.unit(SUB).drawn);
        }
    }
}

#[test]
fn rescue_rejects_foreign_accounts() {
    let mut env = Env::lend_only_position(450 * USDC);
    move_price_past_trigger(&mut env);

    let mut wrong_trader = env.rescue_ix();
    let other = env.ctx.actor_pubkey("taker1");
    wrong_trader.accounts[7] = AccountMeta::new(phoenix_trader(&other, 0), false);
    let result = env.send_as_keeper(vec![wrong_trader]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountAddress as u32), "another trader's account: {}", failure_logs(&result));

    let mut wrong_hawkeye = env.rescue_ix();
    let position = wrong_hawkeye.accounts.iter().position(|meta| meta.pubkey == Pubkey::new_from_array(HAWKEYE_PROGRAM_ID)).unwrap();
    wrong_hawkeye.accounts[position] = AccountMeta::new_readonly(Pubkey::new_unique(), false);
    let result = env.send_as_keeper(vec![wrong_hawkeye]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidProgramId as u32));

    let mut fake_unit = env.rescue_ix();
    fake_unit.accounts[3] = AccountMeta::new(Pubkey::new_unique(), false);
    let result = env.send_as_keeper(vec![fake_unit]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountOwner as u32), "a unit not owned by the program: {}", failure_logs(&result));

    env.send_as_keeper(vec![env.rescue_ix()]).expect("the genuine rescue still works");
}

#[test]
fn revoked_permission_blocks_rescues_and_renewal_restores_them() {
    let mut env = Env::lend_only_position(450 * USDC);
    move_price_past_trigger(&mut env);

    let now = env.now();
    env.set_permission(0, now, None).expect("revoke: zero bits, expiring now, no action count");
    let result = env.send_as_keeper(vec![env.rescue_ix()]);
    let phoenix = Pubkey::new_from_array(unliq::constants::PHOENIX_PROGRAM_ID);
    assert_eq!(failing_program(&result), Some(phoenix), "Phoenix itself rejects the guard's deposit after revocation: {}", failure_logs(&result));
    assert_eq!(env.unit(SUB).drawn, 0);

    let bits = unliq_tests::PHOENIX_DEPOSIT_PERMISSION | unliq_tests::PHOENIX_POSITION_AUTHORITY_PERMISSION;
    env.set_permission(bits, now + 90 * 86_400, Some(500)).expect("renew for 90 days and 500 actions");
    env.send_as_keeper(vec![env.rescue_ix()]).expect("rescue works again after renewal");
    assert!(env.unit(SUB).drawn > 0);
}
