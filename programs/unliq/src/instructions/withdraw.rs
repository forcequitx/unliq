/*! Owner takes USDC out of the reserve and/or the tip escrow; pins stay covered, gains pay the yield fee, and fees still owed
are paid (or kept backed in the guard) before the Lend tier is emptied. */

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::shared::accounting::{Reserve, settle_fees_owed, yield_fee_base};
use super::shared::guard::guard_signer;
use super::shared::owner_reserve_accounts::OwnerReserveAccounts;
use crate::cpi::token_transfer;
use crate::error::UnliqError;
use crate::events::{EVENT_WITHDRAW, Event, emit};
use crate::external::{accepts_transfer, require_token_owner};
use crate::math;
use crate::parse::Reader;
use crate::state::{Ledger, load_mut};

/** Accounts: as for deposit (README lists writability).
Data: amount u64 (from the reserve), escrow u64 (from the tip escrow). */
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
    require_token_owner(accounts.owner_usdc, accounts.owner.key(), &ledger.usdc_mint)?;
    if escrow > ledger.escrow {
        return Err(UnliqError::InsufficientEscrow.into());
    }

    guard_signer!(ledger, signer);
    let reserve = cover_fees_owed(&accounts, &mut ledger, amount, &signer)?;
    let fee = if amount > 0 { withdraw_reserve(&accounts, &mut ledger, &reserve, amount, &signer)? } else { 0 };
    if escrow > 0 {
        token_transfer(accounts.guard_usdc, accounts.owner_usdc, accounts.guard, escrow, &signer)?;
        ledger.escrow -= escrow;
    }

    emit(&Event {
        owner: ledger.owner,
        amount,
        secondary: escrow,
        tertiary: fee,
        kind: EVENT_WITHDRAW,
        ..Event::default()
    });
    Ok(())
}

/** Pays fees still owed before the reserve is spent. A withdrawal past the instant tier first takes their unpaid part from
Jupiter Lend, so they stay backed in the guard. Returns the reserve as it stands afterwards. */
fn cover_fees_owed(accounts: &OwnerReserveAccounts, ledger: &mut Ledger, amount: u64, signer: &[Signer]) -> Result<Reserve, ProgramError> {
    let mut reserve = accounts.reserve(ledger)?;
    let uncovered_fees = ledger.fees_owed.saturating_sub(reserve.idle_usdc(ledger)).min(reserve.lend);
    if amount > reserve.instant && uncovered_fees > 0 {
        accounts.jupiter.withdraw(accounts.guard, accounts.guard_usdc, accounts.usdc_mint, accounts.token_program, uncovered_fees, signer)?;
        reserve = accounts.reserve(ledger)?;
    }
    if settle_fees_owed(ledger, &reserve, accounts.guard, accounts.guard_usdc, accounts.treasury_usdc, signer)? > 0 {
        reserve = accounts.reserve(ledger)?;
    }
    Ok(reserve)
}

/** Pays `amount` of the reserve to the owner, keeping every pin covered, less the yield fee on its share of the gains; the fee
goes to the treasury, or is owed while the treasury cannot accept it. Returns the fee. */
fn withdraw_reserve(accounts: &OwnerReserveAccounts, ledger: &mut Ledger, reserve: &Reserve, amount: u64, signer: &[Signer]) -> Result<u64, ProgramError> {
    let value = reserve.value();
    if amount > value {
        return Err(UnliqError::InsufficientReserve.into());
    }
    if value - amount < ledger.unused_pins_total {
        return Err(UnliqError::PinsExceedReserve.into());
    }
    let (fee, principal) = math::yield_fee(yield_fee_base(ledger, value), ledger.principal, amount);
    ledger.principal = principal;

    let from_lend = amount.saturating_sub(reserve.instant);
    if from_lend > 0 {
        accounts.jupiter.withdraw(accounts.guard, accounts.guard_usdc, accounts.usdc_mint, accounts.token_program, from_lend, signer)?;
    }
    token_transfer(accounts.guard_usdc, accounts.owner_usdc, accounts.guard, amount - fee, signer)?;
    if accepts_transfer(accounts.treasury_usdc, &ledger.usdc_mint) {
        token_transfer(accounts.guard_usdc, accounts.treasury_usdc, accounts.guard, fee, signer)?;
    } else {
        ledger.fees_owed = ledger.fees_owed.checked_add(fee).ok_or(UnliqError::MathOverflow)?;
    }
    Ok(fee)
}
