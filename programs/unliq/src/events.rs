/*! Structured events written with `sol_log_data`, read by the client package's history (the app's activity log and the
alerts bot). Every event is one fixed 88-byte record; the client decodes `amount`, `secondary` and `tertiary` per kind. */

use bytemuck::{Pod, Zeroable};
use pinocchio::log::sol_log_data;
use pinocchio::pubkey::Pubkey;

/** `amount` deposited into the reserve, `secondary` added to the tip escrow, `tertiary` lent to Jupiter. */
pub const EVENT_DEPOSIT: u8 = 1;
/** `amount` taken from the reserve, `secondary` from the tip escrow, `tertiary` the yield fee (at ledger close too; owed fees paid
there were reported by the events that charged them). */
pub const EVENT_WITHDRAW: u8 = 2;
/** `amount` moved from Jupiter Lend to the instant tier, `secondary` the unit's armed need, `tertiary` lent back to Jupiter Lend
while the unit has no armed need. */
pub const EVENT_ARM: u8 = 3;
/** `amount` rescued, `secondary` of it from the cross account, `tertiary` from Jupiter Lend. */
pub const EVENT_RESCUE: u8 = 4;
/** `amount` is the safe window's start time (zero when no window is open). */
pub const EVENT_OBSERVE: u8 = 5;
/** `amount` moved back, `secondary` of the drawn money settled, `tertiary` the save fee. */
pub const EVENT_SWEEP: u8 = 6;
/** `amount` locked, `secondary` required, `tertiary` of it from Jupiter Lend. */
pub const EVENT_LOCK: u8 = 7;
/** `amount` is the unit's cap, `secondary` its pin. */
pub const EVENT_UNIT: u8 = 8;
/** A closed position settled with less than was drawn: `amount` did not come back and counts against the weekly limit,
`secondary` the drawn money settled. */
pub const EVENT_LOSS: u8 = 9;
/** `amount` USDC returned from the cross account into the reserve, `tertiary` lent to Jupiter. */
pub const EVENT_RELEND: u8 = 10;

/** One fixed-size record per event; unused fields are zero. */
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct Event {
    pub owner: Pubkey,
    pub amount: u64,
    /** Second and third amounts, whose meaning depends on `kind`: each `EVENT_*` constant above says what they hold. */
    pub secondary: u64,
    pub tertiary: u64,
    pub tip: u64,
    pub score_before: u64,
    pub score_after: u64,
    pub subaccount: u8,
    pub kind: u8,
    pub _padding: [u8; 6],
}

/** Size the client package decodes (`EVENT_SIZE` in `packages/client/src/layouts.ts`). */
pub const EVENT_SIZE: usize = 88;
const _: () = assert!(core::mem::size_of::<Event>() == EVENT_SIZE);

pub fn emit(event: &Event) {
    sol_log_data(&[b"unliq", bytemuck::bytes_of(event)]);
}
