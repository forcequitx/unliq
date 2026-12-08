/*! Closes an owner's ledger once its units are closed: turns every Jupiter share and Phoenix token into USDC, pays fees, sends the
rest to the owner's USDC account, and closes the guard's accounts and the ledger. The owner or the upgrade authority signs; rent repays
the signer for an owner USDC account it created, and all other rent and money go only to the owner. */

use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio_associated_token_account::instructions::CreateIdempotent;
use pinocchio_token::instructions::{Burn, CloseAccount};

use super::shared::accounting::{instant_balance, yield_fee_base};
use super::shared::guard::guard_signer;
use crate::constants::{ASSOCIATED_TOKEN_PROGRAM_ID, CLOSE_DUST_LIMIT, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID};
use crate::cpi::{Ember, JupiterLend, token_transfer};
use crate::error::UnliqError;
use crate::events::{EVENT_WITHDRAW, Event, emit};
use crate::external::{self, require_key, require_program, require_token_owner, require_upgrade_authority};
use crate::math;
use crate::parse::{AccountCursor, Reader};
use crate::pda_account::close_program_account;
use crate::state::{Config, Ledger, load, load_mut};

/** Accounts: authority (signer: the owner or the upgrade authority), owner, owner_usdc (created from the ledger's rent if missing),
config, treasury_usdc, program_data, ledger, guard, guard_usdc, guard_canonical, usdc_mint, canonical_mint, token_program,
Ember program, Ember state, Ember vault, then the Jupiter block (README lists writability). Data: none. */
pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    reader.finish()?;
    let accounts = CloseLedgerAccounts::parse(accounts)?;
    let owner_usdc_rent = {
        let ledger = load_mut::<Ledger>(accounts.ledger, program_id)?;
        accounts.bind(&ledger, program_id)?;
        if ledger.unit_count != 0 {
            return Err(UnliqError::LedgerHasUnits.into());
        }
        guard_signer!(ledger, signer);
        accounts.convert_to_usdc(&ledger, &signer)?;
        let ReserveEmptied { returned, yield_fee, owner_usdc_rent } = accounts.empty_reserve(&ledger, &signer)?;
        for account in [accounts.guard_usdc, accounts.jupiter.guard_jl, accounts.guard_canonical] {
            CloseAccount { account, destination: accounts.owner, authority: accounts.guard }.invoke_signed(&signer)?;
        }
        let escrow_back = ledger.escrow.min(returned);
        emit(&Event { owner: ledger.owner, amount: returned - escrow_back, secondary: escrow_back, tertiary: yield_fee, kind: EVENT_WITHDRAW, ..Event::default() });
        owner_usdc_rent
    };
    {
        let mut config = load_mut::<Config>(accounts.config, program_id)?;
        config.open_ledgers = config.open_ledgers.saturating_sub(1);
    }
    accounts.repay_account_rent(owner_usdc_rent)?;
    close_program_account(accounts.ledger, accounts.owner)
}

/** The accounts `close_ledger` reads, in instruction order. */
struct CloseLedgerAccounts<'a> {
    authority: &'a AccountInfo,
    owner: &'a AccountInfo,
    owner_usdc: &'a AccountInfo,
    config: &'a AccountInfo,
    treasury_usdc: &'a AccountInfo,
    program_data: &'a AccountInfo,
    ledger: &'a AccountInfo,
    guard: &'a AccountInfo,
    guard_usdc: &'a AccountInfo,
    guard_canonical: &'a AccountInfo,
    token_program: &'a AccountInfo,
    ember: Ember<'a>,
    jupiter: JupiterLend<'a>,
}

impl<'a> CloseLedgerAccounts<'a> {
    fn parse(accounts: &'a [AccountInfo]) -> Result<Self, ProgramError> {
        let mut cursor = AccountCursor::new(accounts);
        let authority = cursor.signer()?;
        let owner = cursor.next()?;
        let owner_usdc = cursor.next()?;
        let config = cursor.next()?;
        let treasury_usdc = cursor.next()?;
        let program_data = cursor.next()?;
        let ledger = cursor.next()?;
        let guard = cursor.next()?;
        let guard_usdc = cursor.next()?;
        let guard_canonical = cursor.next()?;
        let usdc_mint = cursor.next()?;
        let canonical_mint = cursor.next()?;
        let token_program = cursor.next()?;
        let ember = Ember::parse(&mut cursor, usdc_mint, canonical_mint)?;
        let jupiter = JupiterLend::parse(&mut cursor)?;
        cursor.finish()?;
        require_program(token_program, &TOKEN_PROGRAM_ID)?;
        ember.validate()?;
        Ok(Self { authority, owner, owner_usdc, config, treasury_usdc, program_data, ledger, guard, guard_usdc, guard_canonical, token_program, ember, jupiter })
    }

    /** Checks the signer is the owner or the upgrade authority, and that the guard, mint, treasury and Jupiter accounts are the
    ledger's and the config's. */
    fn bind(&self, ledger: &Ledger, program_id: &Pubkey) -> Result<(), ProgramError> {
        require_key(self.owner, &ledger.owner)?;
        if self.authority.key() != self.owner.key() {
            require_upgrade_authority(program_id, self.program_data, self.authority)?;
        }
        require_key(self.guard, &ledger.guard)?;
        require_key(self.guard_usdc, &ledger.guard_usdc)?;
        require_key(self.guard_canonical, &ledger.guard_canonical)?;
        require_key(self.ember.usdc_mint, &ledger.usdc_mint)?;
        require_key(self.ember.canonical_mint, &ledger.canonical_mint)?;
        require_key(self.jupiter.lending, &ledger.lending)?;
        require_key(self.treasury_usdc, &load::<Config>(self.config, program_id)?.treasury_usdc)
    }

    /** Turns the guard's Phoenix tokens (through Ember) and Jupiter shares (by redeeming them) into guard USDC. Amounts worth
    less than `CLOSE_DUST_LIMIT` atoms, which Ember and Jupiter refuse, are burned so that no dust can keep the accounts open. */
    fn convert_to_usdc(&self, ledger: &Ledger, signer: &[Signer]) -> Result<(), ProgramError> {
        let phoenix_tokens = external::token_balance(self.guard_canonical, &ledger.guard_canonical, &ledger.canonical_mint)?;
        if phoenix_tokens >= CLOSE_DUST_LIMIT {
            self.ember.unwrap_to_usdc(self.guard, self.guard_usdc, self.guard_canonical, self.token_program, phoenix_tokens, signer)?;
        } else if phoenix_tokens > 0 {
            Burn { account: self.guard_canonical, mint: self.ember.canonical_mint, authority: self.guard, amount: phoenix_tokens }.invoke_signed(signer)?;
        }
        let shares = external::token_balance(self.jupiter.guard_jl, &ledger.guard_jl, &ledger.f_token_mint)?;
        let shares_value = math::lend_value(shares, external::lending(self.jupiter.lending)?.token_exchange_price);
        if shares_value >= CLOSE_DUST_LIMIT {
            self.jupiter.redeem(self.guard, self.guard_usdc, self.ember.usdc_mint, self.token_program, shares, signer)?;
        } else if shares > 0 {
            Burn { account: self.jupiter.guard_jl, mint: self.jupiter.f_token_mint, authority: self.guard, amount: shares }.invoke_signed(signer)?;
        }
        Ok(())
    }

    /** Pays owed fees, then the yield fee, to the treasury when it can receive them (otherwise both are waived) and sends the rest
    to the owner's own USDC account. Reports only the yield fee: the events that charged the owed fees already counted them. */
    fn empty_reserve(&self, ledger: &Ledger, signer: &[Signer]) -> Result<ReserveEmptied, ProgramError> {
        let balance = external::token_balance(self.guard_usdc, &ledger.guard_usdc, &ledger.usdc_mint)?;
        let reserve_usdc = instant_balance(ledger, balance);
        let (yield_fee, _) = math::yield_fee(yield_fee_base(ledger, reserve_usdc), ledger.principal, reserve_usdc);
        let due = ledger.fees_owed.saturating_add(yield_fee).min(balance);
        let fee = if due > 0 && external::accepts_transfer(self.treasury_usdc, &ledger.usdc_mint) { due } else { 0 };
        token_transfer(self.guard_usdc, self.treasury_usdc, self.guard, fee, signer)?;
        let returned = balance - fee;
        let owner_usdc_rent = if returned > 0 { self.create_owner_usdc_if_missing(ledger)? } else { 0 };
        if returned > 0 {
            require_token_owner(self.owner_usdc, &ledger.owner, &ledger.usdc_mint)?;
        }
        token_transfer(self.guard_usdc, self.owner_usdc, self.guard, returned, signer)?;
        Ok(ReserveEmptied { returned, yield_fee: fee.saturating_sub(ledger.fees_owed), owner_usdc_rent })
    }

    /** Creates the owner's USDC associated token account when it does not exist, paid by the signer; returns what the signer paid,
    which the ledger's rent repays at the end, so receiving the money costs neither the signer nor the owner anything. */
    fn create_owner_usdc_if_missing(&self, ledger: &Ledger) -> Result<u64, ProgramError> {
        if !self.owner_usdc.data_is_empty() {
            return Ok(0);
        }
        require_key(self.owner_usdc, &external::associated_token_address(&ledger.owner, &ledger.usdc_mint))?;
        require_program(self.jupiter.associated_token_program, &ASSOCIATED_TOKEN_PROGRAM_ID)?;
        require_program(self.jupiter.system_program, &SYSTEM_PROGRAM_ID)?;
        let before = self.authority.lamports();
        CreateIdempotent {
            funding_account: self.authority,
            account: self.owner_usdc,
            wallet: self.owner,
            mint: self.ember.usdc_mint,
            system_program: self.jupiter.system_program,
            token_program: self.token_program,
        }
        .invoke()?;
        before.checked_sub(self.authority.lamports()).ok_or(UnliqError::MathUnderflow.into())
    }

    /** Repays the signer what it paid for the owner's USDC account out of the ledger's rent. Runs after every cross-program call,
    since the runtime balances a direct lamport move only across the accounts a call passes. */
    fn repay_account_rent(&self, amount: u64) -> Result<(), ProgramError> {
        if amount == 0 {
            return Ok(());
        }
        let ledger_lamports = self.ledger.lamports().checked_sub(amount).ok_or(UnliqError::MathUnderflow)?;
        let authority_lamports = self.authority.lamports().checked_add(amount).ok_or(UnliqError::MathOverflow)?;
        *self.ledger.try_borrow_mut_lamports()? = ledger_lamports;
        *self.authority.try_borrow_mut_lamports()? = authority_lamports;
        Ok(())
    }
}

/** What emptying the reserve did: USDC sent to the owner, the yield fee paid (owed fees left out), and lamports the signer paid
for the owner's USDC account. */
struct ReserveEmptied {
    returned: u64,
    yield_fee: u64,
    owner_usdc_rent: u64,
}
