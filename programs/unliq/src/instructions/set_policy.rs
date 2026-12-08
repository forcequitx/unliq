/*! Owner tunes the rescue policy within fixed safe bounds. */

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::constants::{
    BPS, MAX_LOCK_HOURS, MAX_STORM_SECS, MAX_SWEEP_WINDOW_SECS, MAX_TRIGGER_SCORE, MIN_ARM_SCORE, MIN_LOCK_HOURS,
    MIN_SWEEP_WINDOW_SECS, MIN_TARGET_GAP, MIN_TARGET_SCORE, MIN_TRIGGER_SCORE,
};
use crate::error::UnliqError;
use crate::external::require_key;
use crate::parse::{AccountCursor, Reader};
use crate::state::{Ledger, load_mut};

pub struct Policy {
    pub arm_score: u16,
    pub trigger_score: u16,
    pub target_score: u16,
    pub lend_share_bps: u16,
    pub sweep_window_secs: u32,
    pub early_trigger: u8,
    pub lock_hours: u8,
    pub cross_allowance: u64,
    pub weekly_limit: u64,
    pub storm_start_ts: i64,
    pub storm_end_ts: i64,
}

impl Policy {
    pub(crate) fn validate(&self) -> Result<(), ProgramError> {
        let no_storm = self.storm_start_ts == 0 && self.storm_end_ts == 0;
        let storm_valid = self.storm_start_ts > 0 && self.storm_end_ts > self.storm_start_ts && self.storm_end_ts - self.storm_start_ts <= MAX_STORM_SECS;
        let valid = (MIN_TRIGGER_SCORE..=MAX_TRIGGER_SCORE).contains(&self.trigger_score)
            && (MIN_ARM_SCORE..=self.trigger_score).contains(&self.arm_score)
            && self.target_score >= MIN_TARGET_SCORE
            && self.target_score as u32 + MIN_TARGET_GAP as u32 <= self.trigger_score as u32
            && self.lend_share_bps as u64 <= BPS
            && (MIN_SWEEP_WINDOW_SECS..=MAX_SWEEP_WINDOW_SECS).contains(&self.sweep_window_secs)
            && self.early_trigger <= 1
            && (MIN_LOCK_HOURS..=MAX_LOCK_HOURS).contains(&self.lock_hours)
            && (no_storm || storm_valid);
        if !valid {
            return Err(UnliqError::InvalidPolicy.into());
        }
        Ok(())
    }
}

/** Accounts: owner (signer), ledger (writable). Data: arm u16, trigger u16, target u16, lend_share_bps u16,
sweep_window_secs u32, early_trigger u8, lock_hours u8, cross_allowance u64, weekly_limit u64, storm_start_ts i64,
storm_end_ts i64 (both zero for no event, otherwise a window of at most 7 days). */
pub(crate) fn process(program_id: &Pubkey, accounts: &[AccountInfo], reader: &mut Reader) -> Result<(), ProgramError> {
    let policy = Policy {
        arm_score: reader.u16()?,
        trigger_score: reader.u16()?,
        target_score: reader.u16()?,
        lend_share_bps: reader.u16()?,
        sweep_window_secs: reader.u32()?,
        early_trigger: reader.u8()?,
        lock_hours: reader.u8()?,
        cross_allowance: reader.u64()?,
        weekly_limit: reader.u64()?,
        storm_start_ts: reader.i64()?,
        storm_end_ts: reader.i64()?,
    };
    reader.finish()?;
    policy.validate()?;

    let mut cursor = AccountCursor::new(accounts);
    let owner = cursor.signer()?;
    let ledger_account = cursor.next()?;
    cursor.finish()?;
    let mut ledger = load_mut::<Ledger>(ledger_account, program_id)?;
    require_key(owner, &ledger.owner)?;
    ledger.arm_score = policy.arm_score;
    ledger.trigger_score = policy.trigger_score;
    ledger.target_score = policy.target_score;
    ledger.lend_share_bps = policy.lend_share_bps;
    ledger.sweep_window_secs = policy.sweep_window_secs;
    ledger.early_trigger = policy.early_trigger;
    ledger.lock_hours = policy.lock_hours;
    ledger.cross_allowance = policy.cross_allowance;
    ledger.weekly_limit = policy.weekly_limit;
    ledger.storm_start_ts = policy.storm_start_ts;
    ledger.storm_end_ts = policy.storm_end_ts;
    Ok(())
}
