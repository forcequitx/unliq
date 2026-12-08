use pinocchio::program_error::ProgramError;

/** Program-specific failures, returned as `ProgramError::Custom(code)`. Codes are fixed; new variants are appended. */
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnliqError {
    /** Unknown tag, short or trailing instruction data, a flag other than 0 or 1, too many or repeated asset ids, trailing
    accounts, arena counts out of bounds, or a zero amount. */
    InvalidInstruction = 6000,
    /** A program account is not the expected program. */
    InvalidProgramId = 6001,
    /** An account is not at the address the ledger, unit or a pinned constant requires. */
    InvalidAccountAddress = 6002,
    /** An account is not owned by the expected program, or a token account by the expected wallet. */
    InvalidAccountOwner = 6003,
    /** An account's size, discriminator, layout version or contents are not what Unliq can read. */
    InvalidAccountData = 6004,
    /** A required signer did not sign. */
    MissingSigner = 6005,
    /** An account the instruction changes was not passed as writable. */
    NotWritable = 6006,
    /** The account to create already exists. */
    AlreadyInitialized = 6007,
    /** The signer is not the program's upgrade authority. */
    NotUpgradeAuthority = 6008,
    /** A token account or mint is for a different token than expected. */
    MintMismatch = 6009,
    /** A policy setting is outside its allowed bounds. */
    InvalidPolicy = 6010,
    /** An amount overflowed. */
    MathOverflow = 6011,
    /** Unused pins would exceed the reserve. */
    PinsExceedReserve = 6012,
    /** The reserve, or the funding it can reach now, holds less than the amount asked for. */
    InsufficientReserve = 6013,
    /** The score is below the effective rescue trigger. */
    BelowTrigger = 6014,
    /** A rescue or lock of the unit reached its full amount within the pacing gap, and the score is below the bypass score. */
    RescuePaced = 6015,
    /** Cap, pins, weekly limit and funding leave nothing to move into the subaccount. */
    NothingToDraw = 6016,
    /** Even the most money available would leave the score at or above the useful limit. */
    RescueNotUseful = 6017,
    /** A rescue left the score above its projection. */
    PostCheckFailed = 6018,
    /** No safe window spans the owner's sweep window yet: none is open, it is too short, or its last sample is too old. */
    SweepWindowIncomplete = 6019,
    /** Phoenix moved more than the unit's drawn money, beyond the rounding tolerance. */
    SweepMovedTooMuch = 6020,
    /** A fresh Pyth price disagrees with Phoenix's mark in the position's favour, so the sweep waits. */
    SweepDeferredByPyth = 6021,
    /** The unit has nothing drawn to sweep. */
    NothingOutstanding = 6022,
    /** A held market is not in a closed period. */
    LockNotClosedPeriod = 6023,
    /** The subaccount holds no position, or already survives the closed period without a deposit. */
    NothingToLock = 6024,
    /** The asset ids given do not match the subaccount's position count. */
    AssetsIncomplete = 6025,
    /** An asset id is not held by the subaccount, or not in Phoenix's PerpAssetMap (including a sweep's Pyth veto asset). */
    AssetNotHeld = 6026,
    /** Phoenix has no last known index price, or no mark price, for a held market. */
    MissingIndexPrice = 6027,
    /** The owner cannot close a unit that still has money drawn. */
    UnitHasOutstanding = 6028,
    /** The escrow holds less than the escrow amount asked for. */
    InsufficientEscrow = 6029,
    /** Hawkeye returned no data, data from another program, or data of the wrong size. */
    HawkeyeReturnMissing = 6030,
    /** Phoenix only queued a withdrawal; nothing arrived. */
    WithdrawalQueued = 6031,
    /** A partial sweep left money drawn while Phoenix still allowed more to move. */
    SweepNotFull = 6032,
    /** A cross-account unit settles only once the cross account holds no position. */
    CrossUnitSettlesWhenClosed = 6033,
    /** An amount went below zero. */
    MathUnderflow = 6034,
    /** The unit belongs to another ledger or owner. */
    UnitLedgerMismatch = 6035,
    /** Hawkeye answered for a different asset than the one asked about. */
    HawkeyeAssetMismatch = 6036,
    /** Ember's unwrap delivered no USDC. */
    UnwrapReturnedNothing = 6037,
    /** Phoenix moved nothing for the sweep's target leverage. */
    SweepMovedNothing = 6038,
    /** The sweep would leave the score above its limit. */
    SweepLeftScoreHigh = 6039,
    /** A ledger closes only once every unit of it is closed. */
    LedgerHasUnits = 6040,
    /** The config closes only once every ledger is closed, unless the upgrade authority forces it. */
    LedgersRemain = 6041,
}

impl From<UnliqError> for ProgramError {
    fn from(error: UnliqError) -> Self {
        ProgramError::Custom(error as u32)
    }
}
