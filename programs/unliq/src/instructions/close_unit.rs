/*! Stops protecting a subaccount and returns the unit's rent to its owner. The owner closes a unit once nothing is outstanding;
the upgrade authority closes any unit at shutdown, when drawn money already sits in the owner's own Phoenix account. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::shared::accounting::{set_armed_need, set_drawn, set_pin};
use crate::error::UnliqError;
use crate::external::{require_key, require_upgrade_authority};
use crate::parse::{AccountCursor, Reader};
use crate::pda_account::close_program_account;
use crate::state::{Ledger, Unit, load_mut};

/** Accounts: authority (signer: the owner or the upgrade authority), owner (writable, receives the rent), ledger (writable),
unit (writable), program_data. Data: none. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    reader.finish()?;
    let mut cursor = AccountCursor::new(accounts);
    let authority = cursor.signer()?;
    let owner = cursor.next()?;
    let ledger_account = cursor.next()?;
    let unit_account = cursor.next()?;
    let program_data = cursor.next()?;
    cursor.finish()?;

    {
        let mut ledger = load_mut::<Ledger>(ledger_account, program_id)?;
        let mut unit = load_mut::<Unit>(unit_account, program_id)?;
        require_key(owner, &ledger.owner)?;
        if unit.ledger != *ledger_account.key() || unit.owner != ledger.owner {
            return Err(UnliqError::UnitLedgerMismatch.into());
        }
        let signed_by_owner = authority.key() == owner.key();
        if (!signed_by_owner || unit.drawn != 0) && require_upgrade_authority(program_id, program_data, authority).is_err() {
            return Err(if signed_by_owner { UnliqError::UnitHasOutstanding } else { UnliqError::NotUpgradeAuthority }.into());
        }
        set_drawn(&mut ledger, &mut unit, 0)?;
        set_pin(&mut ledger, &mut unit, 0)?;
        set_armed_need(&mut ledger, &mut unit, 0);
        ledger.unit_count = ledger.unit_count.checked_sub(1).ok_or(UnliqError::MathUnderflow)?;
    }
    close_program_account(unit_account, owner)
}
