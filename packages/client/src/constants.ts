import { address, type Address } from "@solana/kit";

export const PHOENIX_PROGRAM_ID: Address = address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
export const PHOENIX_LOG_AUTHORITY: Address = address("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS");
export const PHOENIX_GLOBAL_CONFIG: Address = address("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ");
export const HAWKEYE_PROGRAM_ID: Address = address("RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj");
export const EMBER_PROGRAM_ID: Address = address("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");
export const EMBER_STATE: Address = address("6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz");
export const EMBER_VAULT: Address = address("FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq");
export const JUPITER_LEND_PROGRAM_ID: Address = address("jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9");
export const JUPITER_LIQUIDITY_PROGRAM_ID: Address = address("jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC");
export const TOKEN_PROGRAM_ID: Address = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID: Address = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM_ID: Address = address("11111111111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE_ID: Address = address("BPFLoaderUpgradeab1e11111111111111111111111");
/** The all-zero key, which means "unset" for a unit's Pyth feed and window keeper; same bytes as `SYSTEM_PROGRAM_ID`. */
export const ZERO_ADDRESS: Address = address("11111111111111111111111111111111");

/** Mainnet USDC and Jupiter Lend's USDC Earn market (the accounts Jupiter's CPI guide lists). */
export const MAINNET_JUPITER_USDC = {
  usdcMint: address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  lendingAdmin: address("5nmGjA4s7ATzpBQXC5RNceRpaJ7pYw2wKsNBWyuSAZV6"),
  lending: address("2vVYHYM8VYnvZqQWpTJSj8o8DBf1wM8pVs3bsTgYZiqJ"),
  fTokenMint: address("9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D"),
  supplyTokenReserves: address("94vK29npVbyRHXH63rRcTiSr26SFhrQTzbpNJuhQEDu"),
  supplyPosition: address("Hf9gtkM4dpVBahVSzEXSVCAPpKzBsBcns3s8As3z77oF"),
  rateModel: address("5pjzT5dFTsXcwixoab1QDLvZQvpYJxJeBphkyfHGn688"),
  vault: address("BmkUoKMFYBxNSzWXyUjyMJjMAaVz4d8ZnxwwmhDCUXFB"),
  claimAccount: address("HN1r4VfkDn53xQQfeGDYrNuDKFdemAhZsHYRwBrFhsW"),
  liquidity: address("7s1da8DduuBFqGra5bJBjpnvL5E9mGzCuMk1Qkh4or2Z"),
  rewardsRateModel: address("5xSPBiD3TibamAnwHDhZABdB4z4F9dcj5PnbteroBTTd"),
} as const;

export const TAG = {
  INIT_CONFIG: 0,
  INIT_LEDGER: 1,
  DEPOSIT: 2,
  WITHDRAW: 3,
  SET_UNIT: 4,
  SET_POLICY: 5,
  CLOSE_UNIT: 6,
  ARM: 7,
  RESCUE: 8,
  OBSERVE: 9,
  SWEEP: 10,
  LOCK_CLOSED_PERIOD: 11,
  RELEND: 12,
  CLOSE_LEDGER: 13,
  CLOSE_CONFIG: 14,
} as const;

/** USDC atoms per USDC; Phoenix quote lots use the same unit. */
export const USDC = 1_000_000n;
/** Bounds of the program's 8-, 16-, 32- and 64-bit instruction fields. */
export const U8_MAX = 0xff;
export const U16_MAX = 0xffff;
export const U32_MAX = 0xffff_ffff;
export const U64_MAX = (1n << 64n) - 1n;
export const I64_MIN = -(1n << 63n);
export const I64_MAX = (1n << 63n) - 1n;
export const SCORE_SCALE = 1000n;
/** A rescue that would leave the score at or above this is refused as not useful. */
export const USEFUL_SCORE_LIMIT = 950n;
/** A sample at or below this score (and outside closed periods) counts toward the safe window. */
export const SWEEP_PASS_SCORE = 400n;
/** Highest score a sweep may leave the position at; the program also keeps it 50 below the effective trigger. */
export const SWEEP_POST_SCORE = 500n;
/** Score the cross account must stay at or below after money moves out of it into a child. */
export const CROSS_POST_SCORE = 500n;
/** An armed unit stays armed until its score is more than this far below the arm score (`ARM_RELEASE_BAND` in the program). */
export const ARM_RELEASE_BAND = 50n;
/** Arming prepares 0.825 x maintenance margin (1.1 x a rescue from 800 to 500). */
export const ARM_RESERVE_PER_MILLE = 825n;
/** Samples further apart than this restart a unit's safe window. */
export const SAMPLE_GAP_LIMIT_SECS = 1_200;
/** The keeper's spacing between samples while a safe window stays open (one that would open or close it goes at once), well inside
`SAMPLE_GAP_LIMIT_SECS`; a keeper choice, not a program rule. */
export const SAMPLE_SPACING_SECS = 900;
/** Least time between two rescues or locks of one unit below `PACING_BYPASS_SCORE`. */
export const RESCUE_PACING_SECS = 600;
/** At or above this score a rescue or lock ignores the pacing gap. */
export const PACING_BYPASS_SCORE = 900n;
/** Base keeper tip for a rescue, sweep or lock, and for a first arm that moves money; a window sweep pays it to the keeper that
started the safe window. */
export const TIP_BASE = 20_000n;
/** A rescue tip adds this share of the amount saved. */
export const TIP_SAVE_SHARE_BPS = 25n;
/** Cap on the rescue tip's share. */
export const TIP_SAVE_SHARE_CAP = USDC;
/** Unliq's share of reserve gains, charged on withdrawal. */
export const YIELD_FEE_BPS = 1_000n;
/** Basis points in one whole (`BPS` in the program). */
export const BPS = 10_000n;
/** Unliq's fee on rescued money that comes back. */
export const SAVE_FEE_BPS = 50n;
export const JUPITER_EXCHANGE_PRICE_PRECISION = 1_000_000_000_000n;

export const PHOENIX_DEPOSIT_PERMISSION = 1n << 12n;
/** Phoenix requires this bit for `TransferCollateral` and `WithdrawToTargetLeverage` (cross funding, sweeps, settling). */
const PHOENIX_POSITION_AUTHORITY_PERMISSION = 1n << 13n;
/** Every right Unliq's grant holds: rescues and locks deposit; cross funding, sweeps and settling need the position authority. */
export const UNLIQ_PERMISSION_BITS = PHOENIX_DEPOSIT_PERMISSION | PHOENIX_POSITION_AUTHORITY_PERMISSION;
/** The grant Unliq asks for: 90 days and 500 actions, both enforced by Phoenix. */
export const PERMISSION_LIFETIME_SECS = 90 * 86_400;
export const PERMISSION_ACTIONS = 500;

export const POLICY_BOUNDS = {
  minArmScore: 300,
  minTriggerScore: 400,
  maxTriggerScore: 950,
  minTargetScore: 200,
  minTargetGap: 100,
  minSweepWindowSecs: 300,
  maxSweepWindowSecs: 86_400,
  /** Closed-period horizon in hourly funding intervals (48 covers a normal equities weekend, 72 a holiday). */
  minLockHours: 24,
  maxLockHours: 96,
  /** Longest Storm Mode event window. */
  maxStormSecs: 7 * 86_400,
} as const;

/** Storm Mode starts pre-arming this long before the owner's event begins. */
export const STORM_ARM_LEAD_SECS = 1_800;
/** A closed-period lock covers a reopening price up to the market's band edge plus this margin (`LOCK_EXTRA_BAND_BPS` in the program). */
export const LOCK_EXTRA_BAND_BPS = 50n;
export const SECS_PER_DAY = 86_400;

export const DEFAULT_POLICY = {
  armScore: 600,
  triggerScore: 800,
  targetScore: 500,
  lendShareBps: 8_000,
  sweepWindowSecs: 3_600,
  earlyTrigger: false,
  lockHours: 72,
  crossAllowance: 0n,
  weeklyLimit: 0n,
  stormStartTs: 0n,
  stormEndTs: 0n,
} as const;

/** Score points below Phoenix's cancel tier at which the early trigger starts a rescue. */
export const EARLY_TRIGGER_GAP = 25n;

/** Program error names in the order of `UnliqError`: the name of `Custom(code)` is at index code - 6000. */
export const UNLIQ_ERRORS = [
  "InvalidInstruction",
  "InvalidProgramId",
  "InvalidAccountAddress",
  "InvalidAccountOwner",
  "InvalidAccountData",
  "MissingSigner",
  "NotWritable",
  "AlreadyInitialized",
  "NotUpgradeAuthority",
  "MintMismatch",
  "InvalidPolicy",
  "MathOverflow",
  "PinsExceedReserve",
  "InsufficientReserve",
  "BelowTrigger",
  "RescuePaced",
  "NothingToDraw",
  "RescueNotUseful",
  "PostCheckFailed",
  "SweepWindowIncomplete",
  "SweepMovedTooMuch",
  "SweepDeferredByPyth",
  "NothingOutstanding",
  "LockNotClosedPeriod",
  "NothingToLock",
  "AssetsIncomplete",
  "AssetNotHeld",
  "MissingIndexPrice",
  "UnitHasOutstanding",
  "InsufficientEscrow",
  "HawkeyeReturnMissing",
  "WithdrawalQueued",
  "SweepNotFull",
  "CrossUnitSettlesWhenClosed",
  "MathUnderflow",
  "UnitLedgerMismatch",
  "HawkeyeAssetMismatch",
  "UnwrapReturnedNothing",
  "SweepMovedNothing",
  "SweepLeftScoreHigh",
  "LedgerHasUnits",
  "LedgersRemain",
] as const;

export type UnliqErrorName = (typeof UNLIQ_ERRORS)[number];

/** A plain sentence for each program error, shown to owners and written to keeper logs. */
export const UNLIQ_ERROR_MESSAGES: Record<UnliqErrorName, string> = {
  InvalidInstruction: "The request's data or account list is not one Unliq accepts.",
  InvalidProgramId: "A program in the request is not the program Unliq expects.",
  InvalidAccountAddress: "An account in the request is not at the address Unliq expects.",
  InvalidAccountOwner: "An account in the request belongs to the wrong program or wallet.",
  InvalidAccountData: "An account in the request is not one Unliq can read.",
  MissingSigner: "A required signature is missing.",
  NotWritable: "An account Unliq must change was not marked as writable.",
  AlreadyInitialized: "This account already exists.",
  NotUpgradeAuthority: "Only the program's upgrade authority can do this.",
  MintMismatch: "A token account holds a different token than Unliq expects.",
  InvalidPolicy: "A setting is outside its allowed range.",
  MathOverflow: "An amount is too large to calculate safely.",
  PinsExceedReserve: "The money held back for protected accounts would be more than the reserve holds.",
  InsufficientReserve: "The reserve does not hold enough for this amount.",
  BelowTrigger: "The account's score is below the rescue trigger, so no rescue is needed.",
  RescuePaced: "This account was rescued or locked a short time ago; the next one waits for the pacing gap.",
  NothingToDraw: "No reserve money is available for this account within its limits.",
  RescueNotUseful: "Even all the available money would not bring the account's score low enough.",
  PostCheckFailed: "After the deposit the account's score was higher than calculated, so nothing changed.",
  SweepWindowIncomplete: "The account has not stayed safe for the full safe window yet.",
  SweepMovedTooMuch: "The return would move more than the money Unliq has in the account.",
  SweepDeferredByPyth: "Pyth's price disagrees with Phoenix's, so the money stays in the account for now.",
  NothingOutstanding: "This account has no rescued money to return.",
  LockNotClosedPeriod: "The account's market is open, so no closed-period lock is needed.",
  NothingToLock: "This account needs no closed-period lock.",
  AssetsIncomplete: "The request did not list every market the account holds.",
  AssetNotHeld: "The request listed a market the account does not hold.",
  MissingIndexPrice: "Phoenix has no last known price or no mark price for this market yet.",
  UnitHasOutstanding: "This account still holds rescued money; close it once that money is returned.",
  InsufficientEscrow: "The keeper tip escrow does not hold that much.",
  HawkeyeReturnMissing: "Phoenix's margin reader returned no usable answer.",
  WithdrawalQueued: "Phoenix queued the withdrawal instead of sending it, so nothing moved. Try again later.",
  SweepNotFull: "The return left money in the account while more could still move.",
  CrossUnitSettlesWhenClosed: "Money rescued into the cross account returns only once its positions are closed.",
  MathUnderflow: "A calculation went below zero.",
  UnitLedgerMismatch: "This protected account belongs to another reserve.",
  HawkeyeAssetMismatch: "Phoenix's margin reader answered for a different market.",
  UnwrapReturnedNothing: "Unwrapping through Ember delivered no USDC.",
  SweepMovedNothing: "Phoenix moved nothing for this return.",
  SweepLeftScoreHigh: "Returning that much would leave the account too close to a rescue.",
  LedgerHasUnits: "Close every protected account before closing the reserve.",
  LedgersRemain: "Some reserves are still open.",
};

export function unliqErrorName(code: number): UnliqErrorName | undefined {
  return UNLIQ_ERRORS[code - 6000];
}

/** The plain sentence for program error `code`, or undefined when the code is not Unliq's. */
export function unliqErrorMessage(code: number): string | undefined {
  const name = unliqErrorName(code);
  return name ? UNLIQ_ERROR_MESSAGES[name] : undefined;
}
