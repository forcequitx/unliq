/*! Creates the owner's ledger and the guard's USDC, jlUSDC and Phoenix-token accounts. */

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::{Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};
use pinocchio_associated_token_account::instructions::CreateIdempotent;

use crate::constants::{
    ASSOCIATED_TOKEN_PROGRAM_ID, GUARD_SEED, LEDGER_SEED, PHOENIX_PERMISSION_SEED, PHOENIX_PROGRAM_ID, SYSTEM_PROGRAM_ID,
    TOKEN_PROGRAM_ID,
};
use crate::error::UnliqError;
use crate::external::{self, phoenix_trader_address, require_key, require_program};
use crate::parse::{AccountCursor, Reader};
use crate::pda_account::create_program_account;
use crate::state::{Config, LEDGER_SIZE, Ledger, init_account, load_mut};

/** Accounts: owner (signer), config (writable; counts open ledgers), ledger, guard, guard_usdc, guard_jl, guard_canonical,
usdc_mint, f_token_mint, canonical_mint, ember_state, global_config, lending, system, token and associated-token programs
(README lists writability). Data: none. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    reader.finish()?;
    let mut cursor = AccountCursor::new(accounts);
    let owner = cursor.signer()?;
    let config = cursor.next()?;
    let ledger_account = cursor.next()?;
    let guard = cursor.next()?;
    let guard_usdc = cursor.next()?;
    let guard_jl = cursor.next()?;
    let guard_canonical = cursor.next()?;
    let usdc_mint = cursor.next()?;
    let f_token_mint = cursor.next()?;
    let canonical_mint = cursor.next()?;
    let ember_state = cursor.next()?;
    let global_config = cursor.next()?;
    let lending = cursor.next()?;
    let system_program = cursor.next()?;
    let token_program = cursor.next()?;
    let associated_token_program = cursor.next()?;
    cursor.finish()?;
    require_program(system_program, &SYSTEM_PROGRAM_ID)?;
    require_program(token_program, &TOKEN_PROGRAM_ID)?;
    require_program(associated_token_program, &ASSOCIATED_TOKEN_PROGRAM_ID)?;

    let config_usdc_mint = {
        let mut config_state = load_mut::<Config>(config, program_id)?;
        config_state.open_ledgers = config_state.open_ledgers.checked_add(1).ok_or(UnliqError::MathOverflow)?;
        config_state.usdc_mint
    };
    let ember_mints = external::ember_state(ember_state)?;
    let global = external::phoenix_global(global_config)?;
    let lending_market = external::lending(lending)?;
    require_key(usdc_mint, &config_usdc_mint)?;
    if ember_mints.usdc_mint != config_usdc_mint || lending_market.mint != config_usdc_mint || global.canonical_mint != ember_mints.canonical_mint {
        return Err(UnliqError::MintMismatch.into());
    }
    require_key(f_token_mint, &lending_market.f_token_mint)?;
    require_key(canonical_mint, &ember_mints.canonical_mint)?;

    let (expected_ledger, ledger_bump) = find_program_address(&[LEDGER_SEED, owner.key().as_ref()], program_id);
    require_key(ledger_account, &expected_ledger)?;
    let (expected_guard, guard_bump) = find_program_address(&[GUARD_SEED, owner.key().as_ref()], program_id);
    require_key(guard, &expected_guard)?;
    require_key(guard_usdc, &external::associated_token_address(guard.key(), &config_usdc_mint))?;
    require_key(guard_jl, &external::associated_token_address(guard.key(), f_token_mint.key()))?;
    require_key(guard_canonical, &external::associated_token_address(guard.key(), canonical_mint.key()))?;

    for (account, mint) in [(guard_usdc, usdc_mint), (guard_jl, f_token_mint), (guard_canonical, canonical_mint)] {
        CreateIdempotent { funding_account: owner, account, wallet: guard, mint, system_program, token_program }.invoke()?;
    }

    let bump_bytes = [ledger_bump];
    let seeds = [Seed::from(LEDGER_SEED), Seed::from(owner.key().as_ref()), Seed::from(bump_bytes.as_ref())];
    create_program_account(owner, ledger_account, LEDGER_SIZE, program_id, &[Signer::from(&seeds)])?;

    let mut ledger = init_account::<Ledger>(ledger_account)?;
    ledger.owner = *owner.key();
    ledger.guard = *guard.key();
    ledger.permission = find_program_address(&[PHOENIX_PERMISSION_SEED, owner.key().as_ref(), guard.key().as_ref()], &PHOENIX_PROGRAM_ID).0;
    ledger.cross_trader = phoenix_trader_address(owner.key(), 0);
    ledger.usdc_mint = config_usdc_mint;
    ledger.f_token_mint = *f_token_mint.key();
    ledger.canonical_mint = *canonical_mint.key();
    ledger.lending = *lending.key();
    ledger.guard_usdc = *guard_usdc.key();
    ledger.guard_jl = *guard_jl.key();
    ledger.guard_canonical = *guard_canonical.key();
    ledger.guard_bump = guard_bump;
    ledger.set_default_policy();
    Ok(())
}
