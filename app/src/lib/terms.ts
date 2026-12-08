import {
  ARM_RELEASE_BAND,
  DEFAULT_POLICY,
  LOCK_EXTRA_BAND_BPS,
  LOSS_WINDOW_DAYS,
  PERMISSION_ACTIONS,
  PERMISSION_LIFETIME_SECS,
  POLICY_BOUNDS,
  SAMPLE_SPACING_SECS,
  SAVE_FEE_BPS,
  SCORE_SCALE,
  SECS_PER_DAY,
  STORM_ARM_LEAD_SECS,
  SWEEP_PASS_SCORE,
  TIP_BASE,
  TIP_SAVE_SHARE_BPS,
  TIP_SAVE_SHARE_CAP,
  USDC,
  YIELD_FEE_BPS,
} from "@unliq/client";

/** Phoenix's cancel margin as a multiple of maintenance on most markets: its mainnet risk factors are 7,500 and 5,000 bps of
initial margin. Risk-increasing orders start being cancelled at the score this gives. */
export const PHOENIX_CANCEL_TO_MAINTENANCE = 1.5;

const percent = (bps: bigint) => `${Number(bps) / 100}%`;
const usdc = (atoms: bigint) => `${Number(atoms) / Number(USDC)} USDC`;
const windowHours = DEFAULT_POLICY.sweepWindowSecs / 3600;
const HOURS_PER_DAY = SECS_PER_DAY / 3600;

/** Product figures quoted in user-facing text, derived from the program's constants so copy and chain never disagree. */
export const TERMS = {
  liquidationScore: Number(SCORE_SCALE),
  defaultArmScore: DEFAULT_POLICY.armScore,
  defaultTrigger: DEFAULT_POLICY.triggerScore,
  defaultTarget: DEFAULT_POLICY.targetScore,
  safeScore: Number(SWEEP_PASS_SCORE),
  sampleSpacingMinutes: SAMPLE_SPACING_SECS / 60,
  cancelTierScore: Math.floor(Number(SCORE_SCALE) / PHOENIX_CANCEL_TO_MAINTENANCE),
  sweepWindowHours: windowHours,
  /** The default safe window as a noun ("a full hour"), as a span ("Wait 1 hour") and as an adjective ("the one-hour safe window"). */
  sweepWindowNoun: windowHours === 1 ? "hour" : `${windowHours} hours`,
  sweepWindowSpan: windowHours === 1 ? "1 hour" : `${windowHours} hours`,
  sweepWindowAdjective: windowHours === 1 ? "one-hour" : `${windowHours}-hour`,
  yieldFee: percent(YIELD_FEE_BPS),
  rescueFee: percent(SAVE_FEE_BPS),
  keeperTip: usdc(TIP_BASE),
  rescueShare: percent(TIP_SAVE_SHARE_BPS),
  rescueShareCap: usdc(TIP_SAVE_SHARE_CAP),
  permissionDays: PERMISSION_LIFETIME_SECS / SECS_PER_DAY,
  permissionActions: PERMISSION_ACTIONS,
  lossWindowDays: LOSS_WINDOW_DAYS,
  stormMaxDays: POLICY_BOUNDS.maxStormSecs / SECS_PER_DAY,
  stormLeadMinutes: STORM_ARM_LEAD_SECS / 60,
  /** Score points below the prepare score a position must fall before the money prepared for it is released. */
  armReleaseBand: Number(ARM_RELEASE_BAND),
  /** Hours a stock market stays closed over a normal weekend (two days) and over one with a Monday holiday (three days). */
  weekendClosedHours: 2 * HOURS_PER_DAY,
  holidayClosedHours: 3 * HOURS_PER_DAY,
  lockBandMargin: percent(LOCK_EXTRA_BAND_BPS),
} as const;

/** One sentence on keeper tips, shared by the landing page and the deposit form. */
export const KEEPER_TIPS = `${TERMS.keeperTip} per rescue, first preparation, sweep-back or weekend lock, plus ${TERMS.rescueShare} of a rescue (at most ${TERMS.rescueShareCap}). Safety samples and lending prepared money back to Jupiter Lend are free.`;
