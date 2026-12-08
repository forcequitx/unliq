/*! Unliq: one yield-earning USDC reserve that tops up whichever protected Phoenix subaccount is about to be liquidated,
within per-subaccount caps, and sweeps the money back once a program-read safe window has passed. */

pub mod constants;
pub(crate) mod cpi;
pub mod error;
pub mod events;
pub(crate) mod external;
pub mod instructions;
pub mod math;
pub(crate) mod parse;
pub(crate) mod pda_account;
pub mod state;

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::ProgramResult;

use crate::error::UnliqError;
use crate::instructions::tag;
use crate::parse::Reader;

#[cfg(not(feature = "no-entrypoint"))]
pinocchio::entrypoint!(process_instruction);

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], instruction_data: &[u8]) -> ProgramResult {
    let (instruction, payload) = instruction_data.split_first().ok_or(ProgramError::from(UnliqError::InvalidInstruction))?;
    let mut reader = Reader::new(payload);
    match *instruction {
        tag::INIT_CONFIG => instructions::init_config::process(program_id, accounts, &mut reader),
        tag::INIT_LEDGER => instructions::init_ledger::process(program_id, accounts, &mut reader),
        tag::DEPOSIT => instructions::deposit::process(program_id, accounts, &mut reader),
        tag::WITHDRAW => instructions::withdraw::process(program_id, accounts, &mut reader),
        tag::SET_UNIT => instructions::set_unit::process(program_id, accounts, &mut reader),
        tag::SET_POLICY => instructions::set_policy::process(program_id, accounts, &mut reader),
        tag::CLOSE_UNIT => instructions::close_unit::process(program_id, accounts, &mut reader),
        tag::ARM => instructions::arm::process(program_id, accounts, &mut reader),
        tag::RESCUE => instructions::rescue::process(program_id, accounts, &mut reader),
        tag::OBSERVE => instructions::observe::process(program_id, accounts, &mut reader),
        tag::SWEEP => instructions::sweep::process(program_id, accounts, &mut reader),
        tag::LOCK_CLOSED_PERIOD => instructions::lock_closed_period::process(program_id, accounts, &mut reader),
        tag::RELEND => instructions::relend::process(program_id, accounts, &mut reader),
        tag::CLOSE_LEDGER => instructions::close_ledger::process(program_id, accounts, &mut reader),
        tag::CLOSE_CONFIG => instructions::close_config::process(program_id, accounts, &mut reader),
        _ => Err(UnliqError::InvalidInstruction.into()),
    }
}
