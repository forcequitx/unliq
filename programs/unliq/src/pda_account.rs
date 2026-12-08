/*! Creates program-owned PDA accounts, adopting an address someone already sent lamports to, and closes them. */

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::rent::Rent;
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};

use crate::constants::SYSTEM_PROGRAM_ID;
use crate::error::UnliqError;

/** `CreateAccount` fails on a funded address, so a pre-funded PDA is topped up, allocated and assigned instead. */
pub fn create_program_account(payer: &AccountInfo, account: &AccountInfo, space: usize, owner: &Pubkey, signer: &[Signer]) -> Result<(), ProgramError> {
    let rent = Rent::get()?.minimum_balance(space);
    if account.lamports() == 0 {
        return CreateAccount { from: payer, to: account, lamports: rent, space: space as u64, owner }.invoke_signed(signer);
    }
    if !account.is_owned_by(&SYSTEM_PROGRAM_ID) || !account.data_is_empty() {
        return Err(UnliqError::AlreadyInitialized.into());
    }
    let top_up = rent.saturating_sub(account.lamports());
    if top_up > 0 {
        Transfer { from: payer, to: account, lamports: top_up }.invoke()?;
    }
    Allocate { account, space: space as u64 }.invoke_signed(signer)?;
    Assign { account, owner }.invoke_signed(signer)
}

/** Moves every lamport of a program-owned account to `recipient`, then closes the account. */
pub fn close_program_account(account: &AccountInfo, recipient: &AccountInfo) -> Result<(), ProgramError> {
    let lamports = account.lamports();
    *recipient.try_borrow_mut_lamports()? = recipient.lamports().checked_add(lamports).ok_or(UnliqError::MathOverflow)?;
    account.close()
}
