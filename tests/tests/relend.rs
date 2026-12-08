/*! `relend`: the owner moves swept cross-account money back into the reserve; the program withdraws it from Phoenix, unwraps
it through Ember and lends what arrived, or fails with nothing moved. */

use unliq::constants::{BPS, USDC};
use unliq::error::UnliqError;
use unliq::state::Ledger;
use unliq_tests::{Env, custom_error, expect_success, failing_program, failure_logs};
use solana_pubkey::Pubkey;
use solana_signer::Signer;

/** Phoenix mainnet's withdrawal fee as read from its withdraw queue header (0.5 USDC in quote lots). */
const MAINNET_WITHDRAWAL_FEE: u64 = 500_000;

/** Balances a re-lend touches. */
struct RelendBalances {
    /** The owner's Phoenix cross-account collateral, in quote lots. */
    cross: i64,
    /** The owner's wallet USDC. */
    wallet: u64,
    /** The guard's USDC balance: the instant tier plus the tip escrow and owed fees. */
    guard_usdc: u64,
    /** The guard's Jupiter Lend shares (jlUSDC). */
    guard_jl: u64,
    /** The treasury's USDC. */
    treasury: u64,
    ledger: Ledger,
}

impl RelendBalances {
    fn read(env: &mut Env) -> Self {
        let accounts = env.unliq.owner_accounts(&env.user.pubkey());
        Self {
            cross: env.margin(0).collateral_quote_lots,
            wallet: env.token_amount(&env.user_usdc),
            guard_usdc: env.token_amount(&accounts.guard_usdc),
            guard_jl: env.token_amount(&accounts.guard_jl),
            treasury: env.token_amount(&env.treasury_usdc),
            ledger: env.ledger(),
        }
    }

    /** Every amount except the ledger, in field order. */
    fn amounts(&self) -> (i64, u64, u64, u64, u64) {
        (self.cross, self.wallet, self.guard_usdc, self.guard_jl, self.treasury)
    }
}

#[test]
fn relend_moves_cross_money_into_the_reserve_and_counts_what_arrived() {
    let (mut env, on_venue) = Env::swept();
    env.set_withdraw_limits(2_000_000 * USDC, MAINNET_WITHDRAWAL_FEE);
    let before = RelendBalances::read(&mut env);
    let user = env.user.pubkey();
    expect_success(env.send_as_user(env.unliq.relend_instructions(&user, on_venue)), "relend");

    let after = RelendBalances::read(&mut env);
    assert_eq!((before.cross - after.cross) as u64, on_venue, "Phoenix took exactly the amount");
    let arrived = on_venue;
    assert_eq!(after.wallet, before.wallet, "the wallet only passes the money through");
    assert_eq!(after.guard_usdc - before.guard_usdc, arrived - arrived * before.ledger.lend_share_bps as u64 / BPS, "the instant share of what arrived");
    assert!(after.guard_jl > before.guard_jl, "the lend share went to Jupiter Lend");
    assert_eq!(after.treasury, before.treasury);
    assert_eq!(after.ledger.on_venue, 0, "Unliq's money left the cross account, so none of it stays counted there");
    assert_eq!(after.ledger.principal, before.ledger.principal, "returned money is not new principal");
}

/** Phoenix pays a withdrawal in full or queues all of it: one atom over its budget, nothing arrives. */
#[test]
fn relend_is_refused_when_phoenix_only_queues_the_withdrawal() {
    let (mut env, on_venue) = Env::swept();
    env.set_withdraw_limits(on_venue - 1, MAINNET_WITHDRAWAL_FEE);
    let before = RelendBalances::read(&mut env);
    let user = env.user.pubkey();
    let result = env.send_as_user(env.unliq.relend_instructions(&user, on_venue));
    assert_eq!(custom_error(&result), Some(UnliqError::WithdrawalQueued as u32), "{}", failure_logs(&result));
    let after = RelendBalances::read(&mut env);
    assert_eq!(after.amounts(), before.amounts(), "nothing moved, wallet included");
    assert_eq!(after.ledger.on_venue, on_venue);
}

#[test]
fn relend_fails_cleanly_when_the_cross_account_cannot_pay() {
    let (mut env, on_venue) = Env::swept();
    let user = env.user.pubkey();
    let before = RelendBalances::read(&mut env);
    let result = env.send_as_user(env.unliq.relend_instructions(&user, before.cross as u64 + 1));
    let phoenix = Pubkey::new_from_array(unliq::constants::PHOENIX_PROGRAM_ID);
    assert_eq!(failing_program(&result), Some(phoenix), "Phoenix refuses more than the cross account holds: {}", failure_logs(&result));
    let after = RelendBalances::read(&mut env);
    assert_eq!(after.amounts(), before.amounts(), "no leg ran");
    assert_eq!(after.ledger.on_venue, on_venue);
}

#[test]
fn relend_fits_one_v0_transaction_with_the_lookup_table() {
    let (mut env, on_venue) = Env::swept();
    let user = env.user.insecure_clone();
    let table = env.create_lookup_table(env.unliq.lookup_table_addresses(&env.treasury_usdc));
    let relend = env.unliq.relend_instructions(&user.pubkey(), on_venue);
    let size = env.v0_transaction_size(&relend, &user.pubkey(), std::slice::from_ref(&table));
    assert!(size <= 1_232, "re-lend with the table is {size} bytes");
    expect_success(env.send_v0(relend, &[&user], &[table]), "v0 relend");
    assert_eq!(env.ledger().on_venue, 0);
}
