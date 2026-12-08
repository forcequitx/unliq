/*! Instruction tags: the first byte of instruction data. */

pub const INIT_CONFIG: u8 = 0;
pub const INIT_LEDGER: u8 = 1;
pub const DEPOSIT: u8 = 2;
pub const WITHDRAW: u8 = 3;
pub const SET_UNIT: u8 = 4;
pub const SET_POLICY: u8 = 5;
pub const CLOSE_UNIT: u8 = 6;
pub const ARM: u8 = 7;
pub const RESCUE: u8 = 8;
pub const OBSERVE: u8 = 9;
pub const SWEEP: u8 = 10;
pub const LOCK_CLOSED_PERIOD: u8 = 11;
pub const RELEND: u8 = 12;
pub const CLOSE_LEDGER: u8 = 13;
pub const CLOSE_CONFIG: u8 = 14;
