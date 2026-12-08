/*! Shutdown: units and ledgers close with each owner's money and rent going back to that owner; the config closes once no ledger is left, or earlier when the upgrade authority forces it. */

use unliq::constants::USDC;
use unliq::error::UnliqError;
use unliq_tests::{Env, PROTECTED_SUBACCOUNT as SUB, SWEEP_WINDOW_SECS, custom_error, expect_success, failure_logs};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;

fn lamports(env: &Env, address: &Pubkey) -> u64 {
    env.ctx.svm.get_account(address).map_or(0, |account| account.lamports)
}

fn open_ledgers(env: &Env) -> u64 {
    let config = env.ctx.svm.get_account(&env.unliq.config()).expect("config");
    bytemuck::from_bytes::<unliq::state::Config>(&config.data).open_ledgers
}

/** A protected position after a rescue, so the unit has money drawn and the reserve holds both instant and Jupiter money. */
fn rescued() -> Env {
    let env = Env::rescued_position(5_000, SWEEP_WINDOW_SECS);
    assert!(env.unit(SUB).drawn > 0);
    env
}

#[test]
fn the_upgrade_authority_returns_every_owner_their_money_and_rent() {
    let mut env = rescued();
    let (user, admin) = (env.user.pubkey(), env.admin.pubkey());
    let accounts = env.unliq.owner_accounts(&user);
    let unit = env.unliq.unit(&user, SUB);
    let closed = [accounts.ledger, accounts.guard_usdc, accounts.guard_jl, accounts.guard_canonical, unit];
    let rent: u64 = closed.iter().map(|address| lamports(&env, address)).sum();
    let (wallet, usdc, treasury) = (lamports(&env, &user), env.token_amount(&env.user_usdc), env.token_amount(&env.treasury_usdc));
    let instant = env.token_amount(&accounts.guard_usdc);
    assert_eq!(open_ledgers(&env), 1);

    expect_success(env.send_as_admin(vec![env.unliq.close_unit_by(&admin, &user, SUB)]), "close unit");
    let ledger = env.ledger();
    let close = env.unliq.close_ledger(&admin, &user, &env.user_usdc, &env.treasury_usdc);
    expect_success(env.send_as_admin(vec![close]), "close ledger");

    for address in closed {
        assert_eq!(lamports(&env, &address), 0, "{address} is closed");
    }
    assert_eq!(lamports(&env, &user) - wallet, rent, "every lamport of rent went to the owner, who paid nothing");
    let returned = env.token_amount(&env.user_usdc) - usdc;
    let fees = env.token_amount(&env.treasury_usdc) - treasury;
    assert!(returned > instant, "the instant tier, the tip escrow and the redeemed Jupiter money all reached the owner ({returned} vs {instant} instant)");
    let balance = returned + fees;
    let reserve_usdc = balance.saturating_sub(ledger.escrow).saturating_sub(ledger.fees_owed);
    let base = (reserve_usdc + ledger.on_venue + ledger.drawn_total).saturating_sub(ledger.cross_in_use);
    let (yield_fee, _) = unliq::math::yield_fee(base, ledger.principal, reserve_usdc);
    assert_eq!(fees, (ledger.fees_owed + yield_fee).min(balance), "of the guard's USDC, the treasury got exactly the owed fees and the yield fee");
    assert_eq!(open_ledgers(&env), 0);

    let config_rent = lamports(&env, &env.unliq.config());
    let authority = lamports(&env, &admin);
    expect_success(env.send_as_admin(vec![env.unliq.close_config(&admin, false)]), "close config");
    assert_eq!(lamports(&env, &env.unliq.config()), 0);
    assert_eq!(lamports(&env, &admin), authority + config_rent - 5_000, "the config's rent went to the upgrade authority, minus the fee");
}

#[test]
fn a_ledger_closes_only_after_its_units() {
    let mut env = rescued();
    let (user, admin) = (env.user.pubkey(), env.admin.pubkey());
    let result = env.send_as_admin(vec![env.unliq.close_ledger(&admin, &user, &env.user_usdc, &env.treasury_usdc)]);
    assert_eq!(custom_error(&result), Some(UnliqError::LedgerHasUnits as u32), "{}", failure_logs(&result));
}

#[test]
fn the_config_waits_for_every_ledger_unless_the_upgrade_authority_forces_it() {
    let mut env = Env::with_ledger();
    let admin = env.admin.pubkey();
    let result = env.send_as_admin(vec![env.unliq.close_config(&admin, false)]);
    assert_eq!(custom_error(&result), Some(UnliqError::LedgersRemain as u32), "{}", failure_logs(&result));

    let stranger = Keypair::new();
    env.ctx.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let result = env.send(vec![env.unliq.close_config(&stranger.pubkey(), true)], &[&stranger]);
    assert_eq!(custom_error(&result), Some(UnliqError::NotUpgradeAuthority as u32), "only the upgrade authority can force it: {}", failure_logs(&result));

    let config_rent = lamports(&env, &env.unliq.config());
    let authority = lamports(&env, &admin);
    expect_success(env.send_as_admin(vec![env.unliq.close_config(&admin, true)]), "forced close");
    assert_eq!(lamports(&env, &env.unliq.config()), 0, "a ledger that cannot close never keeps the deployer's rent locked");
    assert_eq!(lamports(&env, &admin), authority + config_rent - 5_000, "the config's rent went to the upgrade authority, minus the fee");
}

#[test]
fn a_ledger_left_by_a_forced_close_still_closes_under_a_new_config() {
    let mut env = Env::with_ledger();
    let (user, admin) = (env.user.pubkey(), env.admin.pubkey());
    expect_success(env.send_as_admin(vec![env.unliq.close_config(&admin, true)]), "forced close with a ledger open");
    expect_success(env.send_as_admin(vec![env.unliq.init_config(&admin, &env.treasury_usdc)]), "a new config");
    assert_eq!(open_ledgers(&env), 0, "the new config counts no ledger");
    expect_success(env.send_as_user(vec![env.unliq.close_ledger(&user, &user, &env.user_usdc, &env.treasury_usdc)]), "the old ledger closes");
    assert_eq!(open_ledgers(&env), 0, "the count never goes below zero");
    assert_eq!(lamports(&env, &env.unliq.owner_accounts(&user).ledger), 0);
}

#[test]
fn a_forced_config_close_cannot_target_a_ledger() {
    let mut env = Env::with_ledger();
    let admin = env.admin.pubkey();
    let mut close = env.unliq.close_config(&admin, true);
    close.accounts[1].pubkey = env.unliq.owner_accounts(&env.user.pubkey()).ledger;
    let result = env.send_as_admin(vec![close]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountData as u32), "only the config account can be closed this way: {}", failure_logs(&result));
}

/** A stranger signing either close is refused in `owner_checks.rs`; this covers the owner's limit and where the money goes. */
#[test]
fn the_owner_closes_a_unit_only_with_nothing_drawn_and_money_goes_only_to_the_owner() {
    let mut env = rescued();
    let user = env.user.pubkey();
    let stranger = Keypair::new();
    let stranger_usdc = env.create_usdc_account(&stranger.pubkey());

    let result = env.send_as_user(vec![env.unliq.close_unit(&user, SUB)]);
    assert_eq!(custom_error(&result), Some(UnliqError::UnitHasOutstanding as u32), "the owner closes a unit only with nothing drawn: {}", failure_logs(&result));

    let admin = env.admin.pubkey();
    env.send_as_admin(vec![env.unliq.close_unit_by(&admin, &user, SUB)]).expect("the upgrade authority closes the unit at shutdown");
    let result = env.send_as_admin(vec![env.unliq.close_ledger(&admin, &user, &stranger_usdc, &env.treasury_usdc)]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountOwner as u32), "the money cannot go to another wallet: {}", failure_logs(&result));
}

#[test]
fn dust_sent_to_a_reserve_cannot_block_its_close() {
    let mut env = Env::with_ledger();
    let user = env.user.pubkey();
    let accounts = env.unliq.owner_accounts(&user);
    env.set_token_amount(&accounts.guard_canonical, 1);
    env.set_token_amount(&accounts.guard_jl, 3);
    expect_success(env.send_as_user(vec![env.unliq.close_ledger(&user, &user, &env.user_usdc, &env.treasury_usdc)]), "close ledger");
    for address in [accounts.ledger, accounts.guard_usdc, accounts.guard_jl, accounts.guard_canonical] {
        assert_eq!(lamports(&env, &address), 0, "1 Phoenix-token atom and 3 Jupiter shares are burned, not left to block the close");
    }
}

#[test]
fn phoenix_tokens_left_in_a_reserve_come_back_to_the_owner_as_usdc() {
    let mut env = rescued();
    let (user, admin) = (env.user.pubkey(), env.admin.pubkey());
    let accounts = env.unliq.owner_accounts(&user);
    env.send_as_admin(vec![env.unliq.close_unit_by(&admin, &user, SUB)]).expect("close unit");
    env.set_token_amount(&accounts.guard_canonical, 5 * USDC);
    let instant = env.token_amount(&accounts.guard_usdc);
    let usdc = env.token_amount(&env.user_usdc);
    expect_success(env.send_as_admin(vec![env.unliq.close_ledger(&admin, &user, &env.user_usdc, &env.treasury_usdc)]), "close ledger");
    assert!(env.token_amount(&env.user_usdc) - usdc >= instant + 5 * USDC, "the 5 USDC of Phoenix tokens were unwrapped through Ember and sent to the owner");
    assert_eq!(lamports(&env, &accounts.guard_canonical), 0);
}

#[test]
fn a_ledger_with_nothing_to_return_needs_no_owner_usdc_account() {
    let mut env = Env::with_ledger();
    let (user, admin) = (env.user.pubkey(), env.admin.pubkey());
    let missing = Keypair::new().pubkey();
    expect_success(env.send_as_admin(vec![env.unliq.close_ledger(&admin, &user, &missing, &env.treasury_usdc)]), "close ledger");
    assert_eq!(lamports(&env, &env.unliq.owner_accounts(&user).ledger), 0);
}

/** The owner has no USDC account (removed here to stage it): the authority's close creates the owner's associated account and the
ledger's rent repays it, so the money still reaches the owner, the authority pays only transaction fees, and any other address is refused. */
#[test]
fn a_missing_owner_usdc_account_is_created_from_the_ledgers_rent() {
    let mut env = rescued();
    let (user, admin) = (env.user.pubkey(), env.admin.pubkey());
    expect_success(env.send_as_admin(vec![env.unliq.close_unit_by(&admin, &user, SUB)]), "close unit");
    let owner_usdc = env.user_usdc;
    env.ctx.svm.set_account(owner_usdc, solana_account::Account::default()).unwrap();
    assert_eq!(lamports(&env, &owner_usdc), 0, "the owner has no USDC account");

    let other = Keypair::new().pubkey();
    let result = env.send_as_admin(vec![env.unliq.close_ledger(&admin, &user, &other, &env.treasury_usdc)]);
    assert_eq!(custom_error(&result), Some(UnliqError::InvalidAccountAddress as u32), "only the owner's associated account is created: {}", failure_logs(&result));

    let accounts = env.unliq.owner_accounts(&user);
    let closed = [accounts.ledger, accounts.guard_usdc, accounts.guard_jl, accounts.guard_canonical];
    let rent: u64 = closed.iter().map(|address| lamports(&env, address)).sum();
    let (wallet, authority) = (lamports(&env, &user), lamports(&env, &admin));
    expect_success(env.send_as_admin(vec![env.unliq.close_ledger(&admin, &user, &owner_usdc, &env.treasury_usdc)]), "close ledger");

    let account_rent = lamports(&env, &owner_usdc);
    assert!(account_rent > 0 && env.token_amount(&owner_usdc) > 0, "the owner's USDC account now holds their money");
    assert_eq!(lamports(&env, &user) - wallet, rent - account_rent, "the rest of the rent reached the owner's wallet");
    assert_eq!(authority - lamports(&env, &admin), 5_000, "the authority paid only the transaction fee");
}

/** The upgrade authority is also the owner here, and `drawn` is written straight into the unit and ledger to stage it. */
#[test]
fn the_upgrade_authority_closes_a_unit_it_owns_with_money_drawn() {
    let mut env = Env::with_ledger();
    let admin = env.admin.pubkey();
    env.send_as_admin(vec![env.unliq.init_ledger(&admin)]).expect("the upgrade authority's own ledger");
    env.send_as_admin(vec![env.unliq.set_unit(&admin, SUB, 50 * USDC, 0, None)]).expect("its unit");
    let unit = env.unliq.unit(&admin, SUB);
    let ledger = env.unliq.owner_accounts(&admin).ledger;
    let drawn = (10 * USDC).to_le_bytes();
    env.write_account_bytes(&unit, std::mem::offset_of!(unliq::state::Unit, drawn), &drawn);
    env.write_account_bytes(&ledger, std::mem::offset_of!(unliq::state::Ledger, drawn_total), &drawn);
    expect_success(env.send_as_admin(vec![env.unliq.close_unit_by(&admin, &admin, SUB)]), "close unit");
    assert_eq!(lamports(&env, &unit), 0);
}

#[test]
fn an_owner_closes_their_own_ledger_and_gets_everything_back() {
    let mut env = Env::with_ledger();
    env.send_as_user(vec![env.deposit_ix(100 * USDC, USDC)]).expect("deposit");
    let user = env.user.pubkey();
    let usdc = env.token_amount(&env.user_usdc);
    expect_success(env.send_as_user(vec![env.unliq.close_ledger(&user, &user, &env.user_usdc, &env.treasury_usdc)]), "close ledger");
    let returned = env.token_amount(&env.user_usdc) - usdc;
    assert!(returned + 10 >= 101 * USDC, "the deposit and the tip escrow came back, less Jupiter's share rounding ({returned})");
    assert_eq!(lamports(&env, &env.unliq.owner_accounts(&user).ledger), 0);
    assert_eq!(open_ledgers(&env), 0);
}

#[test]
fn close_unit_returns_rent_and_releases_its_pin() {
    let mut env = Env::protected_position(450 * USDC, 5_000, SWEEP_WINDOW_SECS);
    let user = env.user.pubkey();
    env.send_as_user(vec![env.unliq.set_unit(&user, 3, 100 * USDC, 200 * USDC, None)]).expect("unit 3 with a pin");
    assert_eq!(env.ledger().unused_pins_total, 200 * USDC);
    let rent = env.ctx.svm.get_account(&env.unliq.unit(&user, 3)).unwrap().lamports;
    let balance_before = env.ctx.svm.get_balance(&user).unwrap();
    env.send_as_user(vec![env.unliq.close_unit(&user, 3)]).expect("close unit 3");
    assert!(env.ctx.svm.get_account(&env.unliq.unit(&user, 3)).is_none_or(|account| account.lamports == 0 && account.data.is_empty()));
    assert_eq!(env.ctx.svm.get_balance(&user).unwrap(), balance_before + rent - 5_000, "rent back, minus the fee");
    assert_eq!(env.ledger().unused_pins_total, 0);
}
