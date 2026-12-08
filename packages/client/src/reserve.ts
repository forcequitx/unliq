/** Reserve accounting that mirrors the program: scores, drawable amounts, and each unit's best and guaranteed draw. */

import { BPS, CROSS_POST_SCORE, EARLY_TRIGGER_GAP, JUPITER_EXCHANGE_PRICE_PRECISION, POLICY_BOUNDS, SCORE_SCALE, SECS_PER_DAY, STORM_ARM_LEAD_SECS, USDC, YIELD_FEE_BPS } from "./constants";
import { LOSS_WINDOW_DAYS, type Ledger, type Unit } from "./layouts";

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const positive = (value: bigint) => max(value, 0n);
const divCeil = (numerator: bigint, denominator: bigint) => (numerator + denominator - 1n) / denominator;

/** Risk score = maintenance margin / effective collateral x 1000; no collateral means unbounded. */
export function score(maintenance: bigint, effective: bigint): bigint | null {
  if (effective <= 0n) return null;
  return (maintenance * SCORE_SCALE) / effective;
}

const lendValue = (shares: bigint, tokenExchangePrice: bigint) => (shares * tokenExchangePrice) / JUPITER_EXCHANGE_PRICE_PRECISION;

/** Score at which a rescue starts, exactly as the program computes it: the owner's trigger or, with the early option, the lower
of it and `EARLY_TRIGGER_GAP` below Phoenix's cancel tier, never closer than the minimum gap to the target. */
export function effectiveTrigger(policy: { triggerScore: number; targetScore: number; earlyTrigger: boolean }, maintenance: bigint, cancelMargin: bigint): bigint {
  const trigger = BigInt(policy.triggerScore);
  if (!policy.earlyTrigger || cancelMargin === 0n) return trigger;
  const cancelScore = (maintenance * SCORE_SCALE) / cancelMargin;
  return max(min(trigger, positive(cancelScore - EARLY_TRIGGER_GAP)), BigInt(policy.targetScore + POLICY_BOUNDS.minTargetGap));
}

/** Collateral that brings the score to `target`, rounded up to whole USDC as the program does. */
export function rescueAmount(maintenance: bigint, effective: bigint, target: bigint): bigint {
  const gap = divCeil(maintenance * SCORE_SCALE, target) - effective;
  return gap <= 0n ? 0n : divCeil(gap, USDC) * USDC;
}

type ReserveBalances = {
  /** Guard USDC minus escrow and owed fees. */
  instant: bigint;
  /** jlUSDC valued at Jupiter Lend's stored exchange price. */
  lend: bigint;
};

export const reserveValue = (balances: ReserveBalances) => balances.instant + balances.lend;

/** The reserve's instant tier: the guard's USDC above the tip escrow and the fees still owed (`instant_balance` in the program). */
export const instantBalance = (ledger: Pick<Ledger, "escrow" | "feesOwed">, guardUsdcBalance: bigint) => positive(guardUsdcBalance - ledger.escrow - ledger.feesOwed);

export function reserveBalances(ledger: Ledger, guardUsdcBalance: bigint, jlShares: bigint, tokenExchangePrice: bigint): ReserveBalances {
  return {
    instant: instantBalance(ledger, guardUsdcBalance),
    lend: lendValue(jlShares, tokenExchangePrice),
  };
}

type WithdrawQuote = { available: bigint; fromInstant: bigint; fromLend: bigint; fee: bigint; receive: bigint };

/** A withdrawal of `amount` as `withdraw.rs` pays it: `uncoveredFees` leave Jupiter Lend first (`cover_fees_owed`), unused pins stay,
the instant tier goes before Jupiter Lend (which pays out at most `lendWithdrawable` now), and the fee is `YIELD_FEE_BPS` of the gains
share (`math::yield_fee` on `yield_fee_base`). `available` is the most that can come out now. */
export function withdrawQuote(ledger: Ledger, reserve: ReserveBalances & { lendWithdrawable: bigint; uncoveredFees: bigint }, amount: bigint): WithdrawQuote {
  const lend = positive(reserve.lend - reserve.uncoveredFees);
  const payout = positive(min(reserve.lend, reserve.lendWithdrawable) - reserve.uncoveredFees);
  const value = reserve.instant + lend;
  const available = positive(min(value - ledger.unusedPinsTotal, reserve.instant + payout));
  const base = positive(value + ledger.onVenue + ledger.drawnTotal - ledger.crossInUse);
  const gain = positive(base - ledger.principal);
  const fee = base === 0n ? 0n : (((gain * min(amount, base)) / base) * YIELD_FEE_BPS) / BPS;
  const fromInstant = min(amount, reserve.instant);
  return { available, fromInstant, fromLend: positive(amount - fromInstant), fee, receive: positive(amount - fee) };
}

/** Cross-account money that can move into an isolated position while the cross account stays at `CROSS_POST_SCORE` or better. */
export function crossSpare(cross: { maintenance: bigint; effectiveCollateral: bigint; withdrawable: bigint }): bigint {
  if (cross.effectiveCollateral <= 0n) return 0n;
  return min(positive(cross.effectiveCollateral - divCeil(cross.maintenance * SCORE_SCALE, CROSS_POST_SCORE)), cross.withdrawable);
}

/** Money a rescue can use now, by the program's rules: the instant tier, Jupiter Lend up to `lendWithdrawable` (the lesser of
`jupiterWithdrawable()` and Jupiter's vault balance), and cross money (Unliq's plus the unused allowance) within `crossSpare`. Best
counts all of it; guaranteed leaves out cross money while the cross account holds positions, whose losses could consume it first. */
export function availableFunding(input: {
  ledger: Ledger;
  balances: ReserveBalances;
  lendWithdrawable: bigint;
  crossSpare: bigint;
  crossHasPositions: boolean;
}): { best: bigint; guaranteed: bigint } {
  const reserve = input.balances.instant + min(input.balances.lend, input.lendWithdrawable);
  const usable = input.ledger.onVenue + positive(input.ledger.crossAllowance - input.ledger.crossInUse);
  const cross = min(input.crossSpare, usable);
  return { best: reserve + cross, guaranteed: reserve + (input.crossHasPositions ? 0n : cross) };
}

const dayOf = (unixSecs: bigint) => {
  const day = unixSecs / BigInt(SECS_PER_DAY);
  return unixSecs < 0n && unixSecs % BigInt(SECS_PER_DAY) !== 0n ? day - 1n : day;
};

/** Money that did not come back over the last 7 UTC days, today included, read exactly as the program reads its buckets. */
export function weeklyLosses(ledger: Pick<Ledger, "lossByDay" | "lossLastDay">, nowSecs: number): bigint {
  const days = BigInt(LOSS_WINDOW_DAYS);
  const elapsed = dayOf(BigInt(nowSecs)) - ledger.lossLastDay;
  const stale = elapsed < 0n ? 0n : elapsed > days ? days : elapsed;
  let total = 0n;
  for (let back = 0n; back < days - stale; back += 1n) {
    total += ledger.lossByDay[Number((((ledger.lossLastDay - back) % days) + days) % days)] ?? 0n;
  }
  return total;
}

/** What the weekly limit still allows into positions; null when the limit is off. */
export function weeklyHeadroom(ledger: Pick<Ledger, "weeklyLimit" | "drawnTotal" | "lossByDay" | "lossLastDay">, nowSecs: number): bigint | null {
  if (ledger.weeklyLimit === 0n) return null;
  return positive(ledger.weeklyLimit - ledger.drawnTotal - weeklyLosses(ledger, nowSecs));
}

/** Storm Mode runs from `STORM_ARM_LEAD_SECS` before the owner's event start until its end. */
export function stormActive(ledger: Pick<Ledger, "stormStartTs" | "stormEndTs">, nowSecs: number): boolean {
  const now = BigInt(nowSecs);
  return ledger.stormStartTs !== 0n && now >= ledger.stormStartTs - BigInt(STORM_ARM_LEAD_SECS) && now < ledger.stormEndTs;
}

/** Best: the unit's cap headroom against everything not pinned for other units, within the weekly limit.
Guaranteed: the same, assuming every other unit first draws its full cap from the funding and from the weekly limit. */
export function unitDraws(
  unit: Unit,
  units: readonly Unit[],
  funding: { best: bigint; guaranteed: bigint },
  limitLeft: bigint | null,
): { best: bigint; guaranteed: bigint } {
  const others = units.filter((other) => other.subaccount !== unit.subaccount);
  const unusedPin = (other: Unit) => positive(other.pin - other.drawn);
  const othersUnusedPins = others.reduce((sum, other) => sum + unusedPin(other), 0n);
  const headroom = positive(unit.cap - unit.drawn);
  const othersRemainingCaps = others.reduce((sum, other) => sum + positive(other.cap - other.drawn - unusedPin(other)), 0n);
  const best = min(headroom, positive(funding.best - othersUnusedPins));
  const guaranteed = min(headroom, positive(funding.guaranteed - othersUnusedPins - othersRemainingCaps));
  if (limitLeft === null) return { best, guaranteed };
  const othersRemaining = others.reduce((sum, other) => sum + positive(other.cap - other.drawn), 0n);
  return { best: min(best, limitLeft), guaranteed: min(guaranteed, positive(limitLeft - othersRemaining)) };
}

/** USDC atoms as a number of USDC with two decimals and thousands separators. */
export const formatUsdc = (atoms: bigint) => (Number(atoms) / Number(USDC)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
