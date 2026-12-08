use bytemuck::{Pod, Zeroable};
use pinocchio::account_info::{AccountInfo, Ref, RefMut};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::constants::{
    ACCOUNT_VERSION, DEFAULT_ARM_SCORE, DEFAULT_LEND_SHARE_BPS, DEFAULT_LOCK_HOURS, DEFAULT_SWEEP_WINDOW_SECS,
    DEFAULT_TARGET_SCORE, DEFAULT_TRIGGER_SCORE, LOSS_WINDOW_DAYS,
};
use crate::error::UnliqError;
use crate::math;

/** Account types stored by this program, each tagged with an 8-byte discriminator and a layout version. */
pub trait AccountType: Pod {
    const DISCRIMINATOR: [u8; 8];
    fn version(&self) -> u8;
    /** Writes the discriminator and the current layout version into a fresh account. */
    fn stamp(&mut self);
}

/** Program-wide settings fixed once by the upgrade authority. */
#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Config {
    pub discriminator: [u8; 8],
    pub treasury_usdc: Pubkey,
    pub usdc_mint: Pubkey,
    pub version: u8,
    pub _padding: [u8; 7],
    /** Ledgers created and not yet closed; `close_config` requires zero unless the upgrade authority forces the close. It never goes
    below zero: a ledger created under an earlier, force-closed config still closes under a new one. */
    pub open_ledgers: u64,
    pub _reserved: [u8; 48],
}

impl AccountType for Config {
    const DISCRIMINATOR: [u8; 8] = *b"UNLIQCFG";
    fn version(&self) -> u8 {
        self.version
    }
    fn stamp(&mut self) {
        self.discriminator = Self::DISCRIMINATOR;
        self.version = ACCOUNT_VERSION;
    }
}

/** Per-owner reserve: balances, policy and running totals across all protected units. */
#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Ledger {
    pub discriminator: [u8; 8],
    pub owner: Pubkey,
    pub guard: Pubkey,
    pub permission: Pubkey,
    pub cross_trader: Pubkey,
    pub usdc_mint: Pubkey,
    /** Jupiter Lend's jlUSDC share mint, called the fToken mint in Jupiter Lend's own accounts. */
    pub f_token_mint: Pubkey,
    /** Phoenix's collateral token mint (Ember's output), called the canonical mint in Phoenix's Rise SDK. */
    pub canonical_mint: Pubkey,
    pub lending: Pubkey,
    pub guard_usdc: Pubkey,
    /** Guard's jlUSDC account: the reserve's Lend tier. */
    pub guard_jl: Pubkey,
    /** Guard's Phoenix-token (canonical) account. */
    pub guard_canonical: Pubkey,
    /** Net owner deposits that are not yield, used for the yield fee. */
    pub principal: u64,
    /** Keeper tip escrow, held as USDC in the guard USDC account. */
    pub escrow: u64,
    /** USDC Unliq has in the owner's cross account (from sweeps); rescues and locks spend it first and relend brings it back. */
    pub on_venue: u64,
    pub drawn_total: u64,
    /** Sum over units of max(pin - drawn, 0). */
    pub unused_pins_total: u64,
    pub armed_need_total: u64,
    /** Save and yield fees not yet paid to the treasury; a later deposit, withdrawal or ledger close pays them from idle guard USDC. */
    pub fees_owed: u64,
    pub rescues: u64,
    /** Money moved into positions by rescues, all time. */
    pub saved_total: u64,
    /** Most of the owner's own idle cross-account USDC that rescues and locks may move into isolated positions; zero is off. */
    pub cross_allowance: u64,
    /** Allowance money currently inside positions: the sum of every unit's `allowance_in_use`. */
    pub cross_in_use: u64,
    /** Most money Unliq may have in positions plus lose over 7 days, across every unit; zero is off. */
    pub weekly_limit: u64,
    /** Owner-marked event window (Storm Mode) in unix seconds; both zero is none. */
    pub storm_start_ts: i64,
    pub storm_end_ts: i64,
    /** UTC day of the newest `loss_by_day` bucket. */
    pub loss_last_day: i64,
    /** Money that did not come back from a closed position, per UTC day, indexed by day modulo 7. */
    pub loss_by_day: [u64; LOSS_WINDOW_DAYS],
    pub sweep_window_secs: u32,
    pub arm_score: u16,
    pub trigger_score: u16,
    pub target_score: u16,
    pub lend_share_bps: u16,
    pub guard_bump: u8,
    /** 1 when rescues start just below Phoenix's cancel tier whenever that is lower than `trigger_score`. */
    pub early_trigger: u8,
    /** Hours of maximum funding a closed-period lock prepares for (48 covers a normal equities weekend, 72 a holiday). */
    pub lock_hours: u8,
    pub version: u8,
    /** Units created and not yet closed; `close_ledger` requires zero. */
    pub unit_count: u32,
    pub _padding: [u8; 4],
    pub _reserved: [u8; 56],
}

impl AccountType for Ledger {
    const DISCRIMINATOR: [u8; 8] = *b"UNLIQLDG";
    fn version(&self) -> u8 {
        self.version
    }
    fn stamp(&mut self) {
        self.discriminator = Self::DISCRIMINATOR;
        self.version = ACCOUNT_VERSION;
    }
}

impl Ledger {
    pub fn set_default_policy(&mut self) {
        self.arm_score = DEFAULT_ARM_SCORE;
        self.trigger_score = DEFAULT_TRIGGER_SCORE;
        self.target_score = DEFAULT_TARGET_SCORE;
        self.lend_share_bps = DEFAULT_LEND_SHARE_BPS;
        self.sweep_window_secs = DEFAULT_SWEEP_WINDOW_SECS;
        self.lock_hours = DEFAULT_LOCK_HOURS;
    }

    /** Money the weekly limit still allows into positions: unlimited when the limit is off. */
    pub fn weekly_headroom(&self, now: i64) -> u64 {
        let losses = math::window_losses(&self.loss_by_day, self.loss_last_day, math::day_of(now));
        math::weekly_headroom(self.weekly_limit, self.drawn_total, losses)
    }

    pub fn record_loss(&mut self, now: i64, amount: u64) {
        math::record_loss(&mut self.loss_by_day, &mut self.loss_last_day, math::day_of(now), amount);
    }

    pub fn storm_active(&self, now: i64) -> bool {
        math::storm_active(self.storm_start_ts, self.storm_end_ts, now)
    }

    /** Score at which a rescue starts under this ledger's trigger, target and early-trigger option. */
    pub fn effective_trigger(&self, maintenance: u64, cancel_margin: u64) -> u64 {
        math::effective_trigger(self.trigger_score, self.target_score, self.early_trigger == 1, maintenance, cancel_margin)
    }
}

/** One protected Phoenix subaccount: its cap, pin, drawn amount and safe-window state. */
#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Unit {
    pub discriminator: [u8; 8],
    pub owner: Pubkey,
    pub ledger: Pubkey,
    pub trader: Pubkey,
    /** Pyth price account for the sweep veto (all zeros disables it); a stale price never vetoes, an unreadable account fails
    the sweep. */
    pub pyth_feed: Pubkey,
    /** USDC account of the keeper whose sample started the current safe window; the window sweep's tip goes there. */
    pub window_keeper_usdc: Pubkey,
    /** Most money this unit may have drawn at once. */
    pub cap: u64,
    /** Reserve money held back for this unit; other units cannot draw it while unused. */
    pub pin: u64,
    /** Money Unliq moved into this subaccount and has not yet settled. */
    pub drawn: u64,
    /** Instant-tier money prepared for this unit's next rescue. */
    pub armed_need: u64,
    /** Part of `drawn` that came from the owner's cross allowance; counted back first when this unit settles. */
    pub allowance_in_use: u64,
    /** Time of the last rescue or lock that reached its full amount, which starts the pacing gap; zero before any. */
    pub last_rescue_ts: i64,
    pub window_start_ts: i64,
    pub last_sample_ts: i64,
    /** Phoenix asset id that `pyth_feed` prices; the sweep veto compares only this asset. */
    pub pyth_asset_id: u32,
    pub subaccount: u8,
    pub version: u8,
    pub _padding: [u8; 2],
    /** The owner's own value in the subaccount: its effective collateral just before Unliq's first draw (a loss already open then
    included), moved since by cross-account money other instructions moved. Signed, since both can go below zero. Zero while undrawn. */
    pub collateral_before: i64,
    pub _reserved: [u8; 56],
}

impl AccountType for Unit {
    const DISCRIMINATOR: [u8; 8] = *b"UNLIQUNT";
    fn version(&self) -> u8 {
        self.version
    }
    fn stamp(&mut self) {
        self.discriminator = Self::DISCRIMINATOR;
        self.version = ACCOUNT_VERSION;
    }
}

impl Unit {
    pub fn unused_pin(&self) -> u64 {
        self.pin.saturating_sub(self.drawn)
    }

    /** Records the subaccount's effective collateral before Unliq's first draw into it; later draws keep the first value. Call
    before the draw is booked, with the value read before Unliq's money arrived. */
    pub fn record_collateral_before(&mut self, effective_collateral_before: i64) {
        if self.drawn == 0 {
            self.collateral_before = effective_collateral_before;
        }
    }

    /** Keeps the cross unit's record in step when another instruction moves `amount` out of the cross account, so that money
    never counts as the cross unit's loss. */
    pub fn cross_money_moved_out(&mut self, amount: u64) {
        self.collateral_before = self.collateral_before.saturating_sub_unsigned(amount);
    }

    /** Keeps the cross unit's record in step when another instruction moves `amount` into the cross account, so that money never
    counts as the cross unit's gain. */
    pub fn cross_money_moved_in(&mut self, amount: u64) {
        self.collateral_before = self.collateral_before.saturating_add_unsigned(amount);
    }

    /** Closes the safe window, so the next passing sample starts a new one. */
    pub fn reset_window(&mut self) {
        self.window_start_ts = 0;
        self.window_keeper_usdc = [0u8; 32];
    }
}

pub const CONFIG_SIZE: usize = 136;
pub const LEDGER_SIZE: usize = 616;
pub const UNIT_SIZE: usize = 304;
const _: () = assert!(core::mem::size_of::<Config>() == CONFIG_SIZE);
const _: () = assert!(core::mem::size_of::<Ledger>() == LEDGER_SIZE);
const _: () = assert!(core::mem::size_of::<Unit>() == UNIT_SIZE);

/** Borrows a program account as `T` after checking owner, size, discriminator and layout version. */
pub fn load<'a, T: AccountType>(account: &'a AccountInfo, program_id: &Pubkey) -> Result<Ref<'a, T>, ProgramError> {
    if !account.is_owned_by(program_id) {
        return Err(UnliqError::InvalidAccountOwner.into());
    }
    let value = Ref::filter_map(account.try_borrow_data()?, |bytes| bytemuck::try_from_bytes::<T>(bytes).ok()).map_err(|_| UnliqError::InvalidAccountData)?;
    check_header(&*value)?;
    Ok(value)
}

/** Mutable variant of [`load`]; the account must also be writable. */
pub fn load_mut<'a, T: AccountType>(account: &'a AccountInfo, program_id: &Pubkey) -> Result<RefMut<'a, T>, ProgramError> {
    if !account.is_writable() {
        return Err(UnliqError::NotWritable.into());
    }
    if !account.is_owned_by(program_id) {
        return Err(UnliqError::InvalidAccountOwner.into());
    }
    let value = RefMut::filter_map(account.try_borrow_mut_data()?, |bytes| bytemuck::try_from_bytes_mut::<T>(bytes).ok()).map_err(|_| UnliqError::InvalidAccountData)?;
    check_header(&*value)?;
    Ok(value)
}

/** Checks a borrowed account's discriminator and layout version; every mismatch, like a wrong size, is `InvalidAccountData`. */
fn check_header<T: AccountType>(value: &T) -> Result<(), ProgramError> {
    if bytemuck::bytes_of(value).get(..8) != Some(&T::DISCRIMINATOR[..]) || value.version() != ACCOUNT_VERSION {
        return Err(UnliqError::InvalidAccountData.into());
    }
    Ok(())
}

/** Borrows a freshly created, zero-filled program account as `T` and stamps its discriminator and layout version. */
pub fn init_account<'a, T: AccountType>(account: &'a AccountInfo) -> Result<RefMut<'a, T>, ProgramError> {
    let data = account.try_borrow_mut_data()?;
    let mut value = RefMut::filter_map(data, |bytes| bytemuck::try_from_bytes_mut::<T>(bytes).ok()).map_err(|_| UnliqError::InvalidAccountData)?;
    value.stamp();
    Ok(value)
}
