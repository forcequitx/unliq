/*! Setup: `init_config` needs the upgrade authority, `init_ledger` records the guard accounts, each runs once and adopts a
pre-funded address, and attach (Phoenix grant, `init_ledger`, deposit) fits one transaction. */

use unliq::constants::USDC;
use unliq::error::UnliqError;
use unliq_tests::{Env, custom_error, expect_success, failure_logs};
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn config_requires_the_upgrade_authority_and_initialises_once() {
    let mut env = Env::new();
    let stranger = Keypair::new();
    env.ctx.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let ix = env.unliq.init_config(&stranger.pubkey(), &env.treasury_usdc);
    let result = env.send(vec![ix], &[&stranger]);
    assert_eq!(custom_error(&result), Some(UnliqError::NotUpgradeAuthority as u32), "{}", failure_logs(&result));

    let ix = env.unliq.init_config(&env.admin.pubkey(), &env.treasury_usdc);
    env.send_as_admin(vec![ix.clone()]).expect("init config");
    let result = env.send_as_admin(vec![ix]);
    assert_eq!(custom_error(&result), Some(UnliqError::AlreadyInitialized as u32));
}

#[test]
fn ledger_records_guard_accounts_and_rejects_a_second_init() {
    let mut env = Env::with_ledger();
    let ledger = env.ledger();
    let accounts = env.unliq.owner_accounts(&env.user.pubkey());
    assert_eq!(ledger.owner, env.user.pubkey().to_bytes());
    assert_eq!(ledger.guard, accounts.guard.to_bytes());
    assert_eq!(ledger.guard_usdc, accounts.guard_usdc.to_bytes());
    assert_eq!(ledger.guard_jl, accounts.guard_jl.to_bytes());
    assert_eq!(ledger.guard_canonical, accounts.guard_canonical.to_bytes());
    assert_eq!(ledger.permission, accounts.permission.to_bytes());
    assert_eq!(ledger.cross_trader, accounts.cross_trader.to_bytes());
    assert_eq!((ledger.trigger_score, ledger.target_score, ledger.arm_score), (800, 500, 600));

    let ix = env.unliq.init_ledger(&env.user.pubkey());
    let result = env.send_as_user(vec![ix]);
    assert_eq!(custom_error(&result), Some(UnliqError::AlreadyInitialized as u32));
}

#[test]
fn dust_sent_to_future_accounts_does_not_block_setup() {
    let mut env = Env::new();
    let user = env.user.pubkey();
    let accounts = env.unliq.owner_accounts(&user);
    let unit = env.unliq.unit(&user, 1);
    for address in [env.unliq.config(), accounts.ledger, unit] {
        env.ctx.svm.airdrop(&address, 1_000_000).unwrap();
    }
    let init = env.unliq.init_config(&env.admin.pubkey(), &env.treasury_usdc);
    env.send_as_admin(vec![init]).expect("config adopts a pre-funded address");
    let init_ledger = env.unliq.init_ledger(&user);
    env.send_as_user(vec![init_ledger]).expect("ledger adopts a pre-funded address");
    let set_unit = env.unliq.set_unit(&user, 1, 100 * USDC, 0, None);
    env.send_as_user(vec![set_unit]).expect("unit adopts a pre-funded address");
    assert_eq!(env.unit(1).cap, 100 * USDC);
    assert_eq!(env.ledger().owner, user.to_bytes());
}

#[test]
fn attach_fits_one_v1_transaction() {
    let mut env = Env::new();
    let init = env.unliq.init_config(&env.admin.pubkey(), &env.treasury_usdc);
    env.send_as_admin(vec![init]).expect("config");
    let user = env.user.pubkey();
    let mut attach = env.grant_permission_ixs(90 * 86_400, 500);
    attach.push(env.unliq.init_ledger(&user));
    attach.push(env.deposit_ix(50 * USDC, USDC));
    let size = env.v1_transaction_size(&attach, &user);
    assert!(size <= 4_096, "attach fits one v1 transaction: {size} bytes");
    expect_success(env.send_as_user(attach), "attach");
    assert_eq!(env.ledger().principal, 50 * USDC);
    assert!(env.ctx.svm.get_account(&env.unliq.owner_accounts(&user).permission).is_some(), "Phoenix permission exists");
}

#[test]
fn attach_is_one_atomic_v0_transaction_with_the_lookup_table() {
    let mut env = Env::new();
    let init = env.unliq.init_config(&env.admin.pubkey(), &env.treasury_usdc);
    env.send_as_admin(vec![init]).expect("init config");
    let user = env.user.insecure_clone();
    let table = env.create_lookup_table(env.unliq.lookup_table_addresses(&env.treasury_usdc));
    let attach = |env: &Env, amount: u64| {
        let mut instructions = env.grant_permission_ixs(90 * 86_400, 500);
        instructions.push(env.unliq.init_ledger(&env.user.pubkey()));
        instructions.push(env.deposit_ix(amount, USDC));
        instructions
    };

    let size = env.v0_transaction_size(&attach(&env, 600 * USDC), &user.pubkey(), std::slice::from_ref(&table));
    assert!(env.v0_transaction_size(&attach(&env, 600 * USDC), &user.pubkey(), &[]) > 1_232, "without the table attach does not fit v0");
    assert!(size <= 1_232, "attach with the table is {size} bytes");

    let wallet = env.token_amount(&env.user_usdc);
    let result = env.send_v0(attach(&env, wallet + 1), &[&user], std::slice::from_ref(&table));
    assert!(result.is_err(), "a deposit above the wallet balance fails");
    let accounts = env.unliq.owner_accounts(&user.pubkey());
    assert!(env.ctx.svm.get_account(&accounts.ledger).is_none_or(|account| account.data.is_empty()), "the failed attach left no ledger");
    assert!(env.ctx.svm.get_account(&accounts.permission).is_none_or(|account| account.data.is_empty()), "and no Phoenix permission");

    expect_success(env.send_v0(attach(&env, 600 * USDC), &[&user], &[table]), "v0 attach");
    let ledger = env.ledger();
    assert_eq!((ledger.principal, ledger.escrow), (600 * USDC, USDC));
    assert!(env.ctx.svm.get_account(&accounts.permission).is_some_and(|account| !account.data.is_empty()), "the guard holds the Phoenix permission");
}
