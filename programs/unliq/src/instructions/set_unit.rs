/*! Owner protects a Phoenix subaccount: sets its cap, its pin and an optional Pyth feed for the sweep veto. */

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::{Seed, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};

use super::shared::accounting::{read_reserve, set_pin};
use crate::constants::{SYSTEM_PROGRAM_ID, UNIT_SEED};
use crate::error::UnliqError;
use crate::events::{EVENT_UNIT, Event, emit};
use crate::external::{phoenix_trader_address, require_key, require_program};
use crate::parse::{AccountCursor, Reader};
use crate::pda_account::create_program_account;
use crate::state::{Ledger, UNIT_SIZE, Unit, init_account, load_mut};

/** Accounts: owner (signer, writable), ledger (writable), unit (writable), guard_usdc, guard_jl, lending, system_program.
Data: subaccount u8, cap u64, pin u64, pyth_feed [u8; 32] (all zeros disables the veto), pyth_asset_id u32 (the asset it
prices). */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let subaccount = reader.u8()?;
    let cap = reader.u64()?;
    let pin = reader.u64()?;
    let pyth_feed = reader.pubkey()?;
    let pyth_asset_id = reader.u32()?;
    reader.finish()?;

    let mut cursor = AccountCursor::new(accounts);
    let owner = cursor.signer()?;
    let ledger_account = cursor.next()?;
    let unit_account = cursor.next()?;
    let guard_usdc = cursor.next()?;
    let guard_jl = cursor.next()?;
    let lending = cursor.next()?;
    let system_program = cursor.next()?;
    cursor.finish()?;
    require_program(system_program, &SYSTEM_PROGRAM_ID)?;

    let mut ledger = load_mut::<Ledger>(ledger_account, program_id)?;
    require_key(owner, &ledger.owner)?;
    let (expected_unit, unit_bump) = find_program_address(&[UNIT_SEED, owner.key().as_ref(), &[subaccount]], program_id);
    require_key(unit_account, &expected_unit)?;
    let reserve = read_reserve(&ledger, guard_usdc, guard_jl, lending)?;

    if unit_account.data_is_empty() {
        let subaccount_bytes = [subaccount];
        let bump_bytes = [unit_bump];
        let seeds = [
            Seed::from(UNIT_SEED),
            Seed::from(owner.key().as_ref()),
            Seed::from(subaccount_bytes.as_ref()),
            Seed::from(bump_bytes.as_ref()),
        ];
        create_program_account(owner, unit_account, UNIT_SIZE, program_id, &[Signer::from(&seeds)])?;
        ledger.unit_count = ledger.unit_count.checked_add(1).ok_or(UnliqError::MathOverflow)?;
        let mut unit = init_account::<Unit>(unit_account)?;
        unit.owner = *owner.key();
        unit.ledger = *ledger_account.key();
        unit.trader = phoenix_trader_address(owner.key(), subaccount);
        unit.subaccount = subaccount;
    }

    let mut unit = load_mut::<Unit>(unit_account, program_id)?;
    let pin_increased = pin > unit.pin;
    set_pin(&mut ledger, &mut unit, pin)?;
    unit.cap = cap;
    unit.pyth_feed = pyth_feed;
    unit.pyth_asset_id = pyth_asset_id;

    if pin_increased && ledger.unused_pins_total > reserve.value() {
        return Err(UnliqError::PinsExceedReserve.into());
    }

    emit(&Event {
        owner: ledger.owner,
        amount: cap,
        secondary: pin,
        subaccount,
        kind: EVENT_UNIT,
        ..Event::default()
    });
    Ok(())
}
