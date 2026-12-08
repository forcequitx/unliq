/*! Closes the program settings at shutdown, returning their rent to the upgrade authority. It waits until every ledger is closed,
unless the upgrade authority forces it, so a ledger that cannot close never keeps the deployer's rent locked. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::error::UnliqError;
use crate::external::require_upgrade_authority;
use crate::parse::{AccountCursor, Reader};
use crate::pda_account::close_program_account;
use crate::state::{Config, load_mut};

/** Accounts: authority (signer, writable; the upgrade authority, receives the rent), config (writable), program_data.
Data: force u8 (1 closes even while ledgers are open, 0 waits for them). */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let force = match reader.u8()? {
        0 => false,
        1 => true,
        _ => return Err(UnliqError::InvalidInstruction.into()),
    };
    reader.finish()?;
    let mut cursor = AccountCursor::new(accounts);
    let authority = cursor.signer()?;
    let config = cursor.next()?;
    let program_data = cursor.next()?;
    cursor.finish()?;
    require_upgrade_authority(program_id, program_data, authority)?;
    let open_ledgers = load_mut::<Config>(config, program_id)?.open_ledgers;
    if open_ledgers != 0 && !force {
        return Err(UnliqError::LedgersRemain.into());
    }
    close_program_account(config, authority)
}
