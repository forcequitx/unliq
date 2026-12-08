/*! Owner adds USDC to the reserve (split between the instant tier and Jupiter Lend) and to the keeper tip escrow. Fees still
owed are paid first, and the Lend share is capped at the USDC left free of the escrow and remaining owed fees, so lending never
spends tips. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::shared::accounting::{credit_deposit, lend_share, settle_fees_owed};
use super::shared::guard::guard_signer;
use super::shared::owner_reserve_accounts::OwnerReserveAccounts;
use crate::cpi::token_transfer;
use crate::error::UnliqError;
use crate::events::{EVENT_DEPOSIT, Event, emit};
use crate::parse::Reader;
use crate::state::{Ledger, load_mut};

/** Accounts: owner (signer), ledger, owner_usdc, config, treasury_usdc, guard, guard_usdc, usdc_mint, token_program, 15 Jupiter
accounts (README lists writability). Data: amount u64 (into the reserve), escrow u64 (into the tip escrow). */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let amount = reader.u64()?;
    let escrow = reader.u64()?;
    reader.finish()?;
    if amount == 0 && escrow == 0 {
        return Err(UnliqError::InvalidInstruction.into());
    }

    let accounts = OwnerReserveAccounts::parse(accounts)?;
    let mut ledger = load_mut::<Ledger>(accounts.ledger, program_id)?;
    accounts.bind(&ledger, program_id)?;

    let total = amount.checked_add(escrow).ok_or(UnliqError::MathOverflow)?;
    token_transfer(accounts.owner_usdc, accounts.guard_usdc, accounts.owner, total, &[])?;
    ledger.escrow = ledger.escrow.checked_add(escrow).ok_or(UnliqError::MathOverflow)?;

    guard_signer!(ledger, signer);
    let mut reserve = accounts.reserve(&ledger)?;
    if settle_fees_owed(&mut ledger, &reserve, accounts.guard, accounts.guard_usdc, accounts.treasury_usdc, &signer)? > 0 {
        reserve = accounts.reserve(&ledger)?;
    }
    let to_lend = lend_share(&ledger, amount, &reserve);
    if to_lend > 0 {
        accounts.jupiter.deposit(accounts.guard, accounts.guard_usdc, accounts.usdc_mint, accounts.token_program, to_lend, &signer)?;
    }
    credit_deposit(&mut ledger, amount, 0)?;

    emit(&Event {
        owner: ledger.owner,
        amount,
        secondary: escrow,
        tertiary: to_lend,
        kind: EVENT_DEPOSIT,
        ..Event::default()
    });
    Ok(())
}
