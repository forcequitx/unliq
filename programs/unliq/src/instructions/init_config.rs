/*! One-time program settings, signed by the program's upgrade authority. */

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::{Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};

use crate::constants::{CONFIG_SEED, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID};
use crate::external::{require_key, require_owner, require_program, require_upgrade_authority};
use crate::parse::{AccountCursor, Reader};
use crate::pda_account::create_program_account;
use crate::state::{CONFIG_SIZE, Config, init_account};

/** Accounts: authority (signer, writable), config (writable), program_data, treasury_usdc, system_program. Data: none. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    reader.finish()?;
    let mut cursor = AccountCursor::new(accounts);
    let authority = cursor.signer()?;
    let config = cursor.next()?;
    let program_data = cursor.next()?;
    let treasury_usdc = cursor.next()?;
    let system_program = cursor.next()?;
    cursor.finish()?;
    require_program(system_program, &SYSTEM_PROGRAM_ID)?;
    require_upgrade_authority(program_id, program_data, authority)?;

    let (expected_config, bump) = find_program_address(&[CONFIG_SEED], program_id);
    require_key(config, &expected_config)?;
    require_owner(treasury_usdc, &TOKEN_PROGRAM_ID)?;
    let usdc_mint = *pinocchio_token::state::TokenAccount::from_account_info(treasury_usdc)?.mint();

    let bump_bytes = [bump];
    let seeds = [Seed::from(CONFIG_SEED), Seed::from(bump_bytes.as_ref())];
    create_program_account(authority, config, CONFIG_SIZE, program_id, &[Signer::from(&seeds)])?;

    let mut state = init_account::<Config>(config)?;
    state.treasury_usdc = *treasury_usdc.key();
    state.usdc_mint = usdc_mint;
    Ok(())
}
