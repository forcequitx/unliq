/*! Owner checks: a stranger signing in the owner's place cannot deposit, withdraw, set a unit or policy, or close the
owner's unit or ledger. */

use unliq::constants::USDC;
use unliq::error::UnliqError;
use unliq_tests::{Env, custom_error, failure_logs};
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;

/** Rebuilds `instruction` with `stranger` signing in the owner's slot (account 0). */
fn signed_by(mut instruction: Instruction, stranger: &Pubkey) -> Instruction {
    let writable = instruction.accounts[0].is_writable;
    instruction.accounts[0] = if writable { AccountMeta::new(*stranger, true) } else { AccountMeta::new_readonly(*stranger, true) };
    instruction
}

#[test]
fn a_stranger_cannot_act_on_someone_elses_ledger() {
    let mut env = Env::with_ledger();
    let user = env.user.pubkey();
    env.send_as_user(vec![env.deposit_ix(100 * USDC, USDC)]).expect("deposit");
    env.send_as_user(vec![env.unliq.set_unit(&user, 1, 50 * USDC, 0, None)]).expect("unit");
    let stranger = Keypair::new();
    env.ctx.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let stranger_usdc = env.create_usdc_account(&stranger.pubkey());
    env.mint_usdc(&stranger_usdc, 10 * USDC);

    let not_owner = UnliqError::InvalidAccountAddress;
    let not_authority = UnliqError::NotUpgradeAuthority;
    let attempts = vec![
        ("withdraw", signed_by(env.unliq.withdraw(&user, &stranger_usdc, &env.treasury_usdc, 10 * USDC, 0), &stranger.pubkey()), not_owner),
        ("deposit", signed_by(env.unliq.deposit(&user, &stranger_usdc, &env.treasury_usdc, USDC, 0), &stranger.pubkey()), not_owner),
        ("set_unit", signed_by(env.unliq.set_unit(&user, 1, 0, 0, None), &stranger.pubkey()), not_owner),
        ("set_policy", signed_by(env.unliq.set_policy(&user, &unliq_tests::client::policy(300, 400, 200, 0, 300)), &stranger.pubkey()), not_owner),
        ("close_unit", env.unliq.close_unit_by(&stranger.pubkey(), &user, 1), not_authority),
        ("close_ledger", env.unliq.close_ledger(&stranger.pubkey(), &user, &env.user_usdc, &env.treasury_usdc), not_authority),
    ];
    for (name, instruction, expected) in attempts {
        let result = env.send(vec![instruction], &[&stranger]);
        assert_eq!(custom_error(&result), Some(expected as u32), "{name}: {}", failure_logs(&result));
    }
    let ledger = env.ledger();
    assert_eq!((ledger.trigger_score, ledger.principal), (800, 100 * USDC), "the owner's ledger is untouched");
    assert_eq!(env.unit(1).cap, 50 * USDC);
}
