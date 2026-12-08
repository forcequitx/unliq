/*! The account set the owner's deposit and withdraw instructions share. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::accounting::{Reserve, read_reserve};
use crate::constants::TOKEN_PROGRAM_ID;
use crate::cpi::JupiterLend;
use crate::external::{require_key, require_program};
use crate::parse::AccountCursor;
use crate::state::{Config, Ledger, load};

/** Accounts deposit and withdraw share: owner (signer), ledger, owner_usdc, config, treasury_usdc, guard, guard_usdc, usdc_mint,
token_program and the 15 Jupiter accounts. */
pub struct OwnerReserveAccounts<'a> {
    pub owner: &'a AccountInfo,
    pub ledger: &'a AccountInfo,
    pub owner_usdc: &'a AccountInfo,
    pub config: &'a AccountInfo,
    pub treasury_usdc: &'a AccountInfo,
    pub guard: &'a AccountInfo,
    pub guard_usdc: &'a AccountInfo,
    pub usdc_mint: &'a AccountInfo,
    pub token_program: &'a AccountInfo,
    pub jupiter: JupiterLend<'a>,
}

impl<'a> OwnerReserveAccounts<'a> {
    pub fn parse(accounts: &'a [AccountInfo]) -> Result<Self, ProgramError> {
        let mut cursor = AccountCursor::new(accounts);
        let parsed = Self {
            owner: cursor.signer()?,
            ledger: cursor.next()?,
            owner_usdc: cursor.next()?,
            config: cursor.next()?,
            treasury_usdc: cursor.next()?,
            guard: cursor.next()?,
            guard_usdc: cursor.next()?,
            usdc_mint: cursor.next()?,
            token_program: cursor.next()?,
            jupiter: JupiterLend::parse(&mut cursor)?,
        };
        cursor.finish()?;
        require_program(parsed.token_program, &TOKEN_PROGRAM_ID)?;
        Ok(parsed)
    }

    /** Checks the signer owns `ledger` and the guard, mint and treasury accounts are the ledger's and the config's. */
    pub fn bind(&self, ledger: &Ledger, program_id: &Pubkey) -> Result<(), ProgramError> {
        require_key(self.owner, &ledger.owner)?;
        require_key(self.guard, &ledger.guard)?;
        require_key(self.usdc_mint, &ledger.usdc_mint)?;
        require_key(self.treasury_usdc, &load::<Config>(self.config, program_id)?.treasury_usdc)
    }

    pub fn reserve(&self, ledger: &Ledger) -> Result<Reserve, ProgramError> {
        read_reserve(ledger, self.guard_usdc, self.jupiter.guard_jl, self.jupiter.lending)
    }
}
