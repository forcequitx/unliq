/*! Instruction-data and account-list readers that fail closed on short or trailing input. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::constants::MAX_ASSETS_PER_UNIT;
use crate::error::UnliqError;

pub struct Reader<'a> {
    data: &'a [u8],
    offset: usize,
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, offset: 0 }
    }

    fn take<const N: usize>(&mut self) -> Result<[u8; N], ProgramError> {
        let end = self.offset.checked_add(N).ok_or(UnliqError::InvalidInstruction)?;
        let bytes = self
            .data
            .get(self.offset..end)
            .and_then(|slice| slice.first_chunk::<N>())
            .copied()
            .ok_or(UnliqError::InvalidInstruction)?;
        self.offset = end;
        Ok(bytes)
    }

    pub fn u8(&mut self) -> Result<u8, ProgramError> {
        Ok(self.take::<1>()?[0])
    }

    pub fn u16(&mut self) -> Result<u16, ProgramError> {
        Ok(u16::from_le_bytes(self.take()?))
    }

    pub fn u32(&mut self) -> Result<u32, ProgramError> {
        Ok(u32::from_le_bytes(self.take()?))
    }

    pub fn u64(&mut self) -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(self.take()?))
    }

    pub fn i64(&mut self) -> Result<i64, ProgramError> {
        Ok(i64::from_le_bytes(self.take()?))
    }

    pub fn pubkey(&mut self) -> Result<Pubkey, ProgramError> {
        self.take()
    }

    /** Phoenix arena account counts: the global trader index, then the active trader buffer. */
    pub fn arena_counts(&mut self) -> Result<(usize, usize), ProgramError> {
        let global_trader_index_count = self.u8()? as usize;
        let active_trader_buffer_count = self.u8()? as usize;
        Ok((global_trader_index_count, active_trader_buffer_count))
    }

    /** A length-prefixed list of distinct asset ids, one per position the subaccount holds (possibly none). */
    pub fn asset_ids(&mut self) -> Result<Vec<u32>, ProgramError> {
        let count = self.u8()? as usize;
        if count > MAX_ASSETS_PER_UNIT {
            return Err(UnliqError::InvalidInstruction.into());
        }
        let mut ids = Vec::with_capacity(count);
        for _ in 0..count {
            let id = self.u32()?;
            if ids.contains(&id) {
                return Err(UnliqError::InvalidInstruction.into());
            }
            ids.push(id);
        }
        Ok(ids)
    }

    pub fn finish(&self) -> Result<(), ProgramError> {
        if self.offset != self.data.len() {
            return Err(UnliqError::InvalidInstruction.into());
        }
        Ok(())
    }
}

pub struct AccountCursor<'a> {
    accounts: &'a [AccountInfo],
    offset: usize,
}

impl<'a> AccountCursor<'a> {
    pub fn new(accounts: &'a [AccountInfo]) -> Self {
        Self { accounts, offset: 0 }
    }

    pub fn next(&mut self) -> Result<&'a AccountInfo, ProgramError> {
        let account = self.accounts.get(self.offset).ok_or(ProgramError::NotEnoughAccountKeys)?;
        self.offset += 1;
        Ok(account)
    }

    pub fn signer(&mut self) -> Result<&'a AccountInfo, ProgramError> {
        let account = self.next()?;
        if !account.is_signer() {
            return Err(UnliqError::MissingSigner.into());
        }
        Ok(account)
    }

    pub fn slice(&mut self, length: usize) -> Result<&'a [AccountInfo], ProgramError> {
        let end = self.offset.checked_add(length).ok_or(ProgramError::NotEnoughAccountKeys)?;
        let slice = self.accounts.get(self.offset..end).ok_or(ProgramError::NotEnoughAccountKeys)?;
        self.offset = end;
        Ok(slice)
    }

    pub fn finish(&self) -> Result<(), ProgramError> {
        if self.offset != self.accounts.len() {
            return Err(UnliqError::InvalidInstruction.into());
        }
        Ok(())
    }
}
