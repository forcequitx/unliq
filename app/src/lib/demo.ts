/** Demo mode: a simulated Phoenix BTC perp account (orders, positions, price) with an Unliq reserve, run by the program's own
rules (scores, rescue sizes, triggers, fees, tips and limits from `@unliq/client`). It never touches a wallet, an RPC, Phoenix or
Solana. */

import {
  ARM_RELEASE_BAND,
  ARM_RESERVE_PER_MILLE,
  BPS,
  DEFAULT_POLICY,
  LOSS_WINDOW_DAYS,
  PACING_BYPASS_SCORE,
  RESCUE_PACING_SECS,
  SAVE_FEE_BPS,
  SCORE_SCALE,
  SECS_PER_DAY,
  SWEEP_PASS_SCORE,
  SWEEP_POST_SCORE,
  TIP_BASE,
  TIP_SAVE_SHARE_BPS,
  TIP_SAVE_SHARE_CAP,
  USDC,
  USEFUL_SCORE_LIMIT,
  effectiveTrigger,
  formatUsdc,
  rescueAmount,
  score,
} from "@unliq/client";

import { formatUsdc as usdc } from "./format";
import { PHOENIX_CANCEL_TO_MAINTENANCE, TERMS } from "./terms";

/** Phoenix's live BTC settings (December 2026): 40x maximum leverage and maintenance at 50% of initial margin, so maintenance is
1.25% of position value. Order cancelling uses the 1.5 x maintenance of most markets (BTC's own is 1.4), as the app's copy does. */
export const DEMO_MARKET = { maintenanceRate: 0.0125, cancelToMaintenance: PHOENIX_CANCEL_TO_MAINTENANCE, lotSize: 0.0001, maxLeverage: 40, minMargin: 10 } as const;

/** The simulated account the demo starts with, and the order and reserve the forms suggest. */
export const DEMO_DEFAULTS = { price: 100_000, balance: 1_000, margin: 400, leverage: 12.5, deposit: 300, minDeposit: 1, limit: 150, escrow: 1 } as const;

const WINDOW_SECS = DEFAULT_POLICY.sweepWindowSecs;
/** Price paths are walked in $10 steps so the keeper sees every level a real market passes through. */
const PATH_STEP_USD = 10;
const MAX_KEEPER_ACTIONS = 40;
const CHART_POINTS = 400;

export type DemoSide = "long" | "short";
export type DemoTone = "info" | "good" | "warn" | "bad";
export type DemoLogEntry = { id: number; clock: number; tone: DemoTone; title: string; detail: string; onChain: string | null };
type DemoMarker = { tick: number; kind: "open" | "close" | "rescue" | "sweep" | "liquidation"; label: string };
type DemoPosition = { side: DemoSide; size: number; entry: number; leverage: number; margin: bigint; unprotectedLiquidation: number };
type DemoTrade = { id: number; side: DemoSide; size: number; entry: number; exit: number; pnl: bigint; outcome: "closed" | "liquidated" };

export type DemoState = {
  clock: number;
  price: number;
  tick: number;
  chart: { tick: number; price: number }[];
  markers: DemoMarker[];
  /** The trader's available USDC (wallet and Phoenix cross balance together). */
  balance: bigint;
  position: DemoPosition | null;
  /** Subaccount collateral: margin plus rescues plus realized profit or loss, in USDC atoms. */
  collateral: bigint;
  /** The price furthest against the open position so far (lowest for a long, highest for a short). */
  worstPrice: number | null;
  attached: boolean;
  instant: bigint;
  lend: bigint;
  escrow: bigint;
  /** Unliq money swept back into the trader's cross account; the next rescue uses it first. */
  onVenue: bigint;
  drawn: bigint;
  /** The subaccount's effective collateral just before the first rescue; a settle counts only collateral above it as Unliq's. */
  collateralBefore: bigint;
  limit: bigint;
  weeklyLimit: bigint;
  losses: { clock: number; amount: bigint }[];
  armedNeed: bigint;
  lastRescueClock: number | null;
  windowStart: number | null;
  earlyTrigger: boolean;
  storm: boolean;
  rescues: number;
  sweeps: number;
  liquidations: number;
  rescued: bigint;
  returned: bigint;
  fees: bigint;
  feesOwed: bigint;
  tips: bigint;
  trades: DemoTrade[];
  log: DemoLogEntry[];
};

export type DemoEvent =
  | { kind: "open"; side: DemoSide; marginUsd: number; leverage: number }
  | { kind: "close" }
  | { kind: "attach"; depositUsd: number; limitUsd: number }
  | { kind: "price"; to: number; quiet?: boolean }
  /** Logs one entry for a price move that the page then plays out as several quiet `price` events. */
  | { kind: "announce"; from: number; to: number }
  | { kind: "wait"; seconds: number }
  | { kind: "weeklyLimit"; usd: number }
  | { kind: "earlyTrigger"; on: boolean }
  | { kind: "storm"; on: boolean };

/** A USD amount in USDC atoms, rounded to the nearest atom. */
export const usdToAtoms = (usd: number) => BigInt(Math.round(usd * 1e6));
/** A price in whole dollars, such as "$93,165". */
export const dollars = (price: number) => `$${Math.round(price).toLocaleString("en-US")}`;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const roundUpUsdc = (amount: bigint) => ((amount + USDC - 1n) / USDC) * USDC;
const roundDownUsdc = (amount: bigint) => (amount / USDC) * USDC;
const roundLots = (size: number) => Math.round(size / DEMO_MARKET.lotSize) * DEMO_MARKET.lotSize;

/** Price at which effective collateral equals maintenance margin. */
export function liquidationPrice(position: Pick<DemoPosition, "side" | "size" | "entry"> | null, collateral: bigint): number | null {
  if (!position || position.size <= 0) return null;
  const { side, size, entry } = position;
  const margin = Number(collateral) / 1e6;
  const m = DEMO_MARKET.maintenanceRate;
  return side === "long" ? (size * entry - margin) / (size * (1 - m)) : (size * entry + margin) / (size * (1 + m));
}

/** Unrealized profit or loss of the open position at `price`, in USDC atoms. */
function unrealized(position: DemoPosition | null, price: number): bigint {
  if (!position) return 0n;
  return usdToAtoms(position.size * (position.side === "long" ? price - position.entry : position.entry - price));
}

/** A quiet, fixed price history ending at the start price, so the chart has a line before the first move. */
const START_HISTORY = Array.from({ length: 40 }, (_, index) => {
  const back = 39 - index;
  return { tick: -back, price: Math.round(DEMO_DEFAULTS.price + back * (12 * Math.sin(back / 3) + 6 * Math.cos(back / 1.7))) };
});

export function initialDemo(): DemoState {
  return {
    clock: 0,
    price: DEMO_DEFAULTS.price,
    tick: 0,
    chart: START_HISTORY.map((point) => ({ ...point })),
    markers: [],
    balance: usdToAtoms(DEMO_DEFAULTS.balance),
    position: null,
    collateral: 0n,
    worstPrice: null,
    attached: false,
    instant: 0n,
    lend: 0n,
    escrow: 0n,
    onVenue: 0n,
    drawn: 0n,
    collateralBefore: 0n,
    limit: 0n,
    weeklyLimit: 0n,
    losses: [],
    armedNeed: 0n,
    lastRescueClock: null,
    windowStart: null,
    earlyTrigger: false,
    storm: false,
    rescues: 0,
    sweeps: 0,
    liquidations: 0,
    rescued: 0n,
    returned: 0n,
    fees: 0n,
    feesOwed: 0n,
    tips: 0n,
    trades: [],
    log: [],
  };
}

/** Phoenix's margin view of the position: maintenance, effective collateral and score (null with no open position). */
export function demoMargin(state: DemoState) {
  const position = state.position;
  const maintenance = position ? usdToAtoms(DEMO_MARKET.maintenanceRate * position.size * state.price) : 0n;
  const effective = state.collateral + unrealized(position, state.price);
  /** Phoenix's score is unbounded once effective collateral is gone; any value past 1000 means liquidatable. */
  const current = position ? (score(maintenance, effective) ?? SCORE_SCALE * 1000n) : null;
  return { maintenance, effective, score: current, unrealized: unrealized(position, state.price) };
}

/** Money in positions plus money that did not come back in the loss window (the last 7 days). */
export function weeklyInUse(state: DemoState): bigint {
  return state.losses.filter((loss) => state.clock - loss.clock < LOSS_WINDOW_DAYS * SECS_PER_DAY).reduce((sum, loss) => sum + loss.amount, state.drawn);
}

/** What the weekly limit still allows; null when it is off. */
export function weeklyHeadroomLeft(state: DemoState): bigint | null {
  return state.weeklyLimit === 0n ? null : max(state.weeklyLimit - weeklyInUse(state), 0n);
}

/** The score at which the program rescues, exactly as `effectiveTrigger` computes it for the live product. */
export function demoTrigger(state: DemoState): bigint {
  const { maintenance } = demoMargin(state);
  const cancelMargin = usdToAtoms((Number(maintenance) / 1e6) * DEMO_MARKET.cancelToMaintenance);
  return effectiveTrigger({ triggerScore: DEFAULT_POLICY.triggerScore, targetScore: DEFAULT_POLICY.targetScore, earlyTrigger: state.earlyTrigger }, maintenance, cancelMargin);
}

/** True once the price has gone past where the same position would have been liquidated without Unliq. */
export function pastUnprotectedLiquidation(state: DemoState): boolean {
  const position = state.position;
  if (!position || state.worstPrice === null) return false;
  return position.side === "long" ? state.worstPrice <= position.unprotectedLiquidation : state.worstPrice >= position.unprotectedLiquidation;
}

function log(state: DemoState, tone: DemoTone, title: string, detail: string, onChain: string | null) {
  state.log.push({ id: state.log.length + 1, clock: state.clock, tone, title, detail, onChain });
}

function mark(state: DemoState, kind: DemoMarker["kind"], label: string) {
  state.markers.push({ tick: state.tick, kind, label });
}

/** A price move or a wait is one chart point; markers made while it runs share its tick, so they sit on that point. */
function beginPoint(state: DemoState) {
  state.tick += 1;
}

function endPoint(state: DemoState) {
  state.chart.push({ tick: state.tick, price: state.price });
  if (state.chart.length > CHART_POINTS) state.chart.splice(0, state.chart.length - CHART_POINTS);
  const first = state.chart[0]!.tick;
  state.markers = state.markers.filter((marker) => marker.tick >= first);
}

function payTip(state: DemoState, amount: bigint): bigint {
  const paid = min(amount, state.escrow);
  state.escrow -= paid;
  state.tips += paid;
  return paid;
}

/** Save fee from the instant tier, or owed until the next deposit or withdrawal when the instant tier is short. */
function chargeSaveFee(state: DemoState, base: bigint): bigint {
  const fee = (base * SAVE_FEE_BPS) / BPS;
  if (state.instant >= fee) state.instant -= fee;
  else state.feesOwed += fee;
  state.fees += fee;
  return fee;
}

function rescue(state: DemoState): boolean {
  const { maintenance, effective, score: current } = demoMargin(state);
  if (current === null || current < demoTrigger(state)) return false;
  const paced = state.lastRescueClock !== null && state.clock - state.lastRescueClock < RESCUE_PACING_SECS;
  if (paced && current < PACING_BYPASS_SCORE) return false;
  const needed = rescueAmount(maintenance, effective, BigInt(DEFAULT_POLICY.targetScore));
  const funding = state.onVenue + state.instant + state.lend;
  const capLeft = max(state.limit - state.drawn, 0n);
  const room = weeklyHeadroomLeft(state);
  const drawable = room === null ? min(capLeft, funding) : min(min(capLeft, funding), room);
  const amount = roundDownUsdc(min(needed, drawable));
  if (amount < USDC) return false;
  const after = score(maintenance, effective + amount);
  if (after === null || after >= USEFUL_SCORE_LIMIT) return false;

  const fromCross = min(amount, state.onVenue);
  const fromInstant = min(amount - fromCross, state.instant);
  const fromLend = amount - fromCross - fromInstant;
  state.onVenue -= fromCross;
  state.instant -= fromInstant;
  state.lend -= fromLend;
  if (state.drawn === 0n) state.collateralBefore = effective;
  state.collateral += amount;
  state.drawn += amount;
  state.rescued += amount;
  state.rescues += 1;
  state.armedNeed = 0n;
  /** Only a rescue that reaches its target starts the pacing gap, so a rescue shrunk by a funding shortage never delays the next. */
  if (amount >= needed) state.lastRescueClock = state.clock;
  state.windowStart = null;
  const share = (amount * TIP_SAVE_SHARE_BPS) / BPS;
  const tip = payTip(state, TIP_BASE + min(share, TIP_SAVE_SHARE_CAP));
  mark(state, "rescue", `+${formatUsdc(amount)}`);

  const sources = [
    fromCross > 0n ? `${usdc(fromCross)} of Unliq money already in your cross account` : null,
    fromInstant > 0n ? `${usdc(fromInstant)} from the instant tier` : null,
    fromLend > 0n ? `${usdc(fromLend)} withdrawn from Jupiter Lend` : null,
  ].filter(Boolean);
  const limitedBy = amount >= needed ? "" : room !== null && room <= min(capLeft, funding) ? " The weekly loss limit capped it." : capLeft <= funding ? " The position's limit capped it." : " The reserve ran short.";
  log(
    state,
    "good",
    `Rescue: ${usdc(amount)} added at score ${current}`,
    `BTC ${dollars(state.price)}. Paid with ${sources.join(", ")}. The score went from ${current} to ${after}, and the liquidation price moved to ${dollars(liquidationPrice(state.position, state.collateral) ?? 0)}.${limitedBy} The keeper earned a ${usdc(tip)} tip from your escrow.`,
    `rescue: one transaction. Hawkeye reads Phoenix's score${fromCross > 0n ? ", Phoenix moves cross-account money into the subaccount" : ""}${fromLend > 0n ? ", Jupiter Lend withdraws USDC" : ""}${fromInstant + fromLend > 0n ? ", Ember wraps USDC and Phoenix deposits it" : ""}, then Hawkeye re-reads the score. If the result is not what the program computed, everything reverts.`,
  );
  return true;
}

function arm(state: DemoState): boolean {
  const { maintenance, score: current } = demoMargin(state);
  if (current === null) return false;
  /** As `arm.rs`: a prepared position stays prepared until its score is more than `ARM_RELEASE_BAND` below the arm score. */
  const held = state.armedNeed > 0n && current + ARM_RELEASE_BAND >= BigInt(DEFAULT_POLICY.armScore);
  const wants = state.storm || current >= BigInt(DEFAULT_POLICY.armScore) || held;
  const capLeft = max(state.limit - state.drawn, 0n);
  const room = weeklyHeadroomLeft(state);
  const available = room === null ? capLeft : min(capLeft, room);
  if (wants && state.armedNeed === 0n && available > 0n) {
    const need = min(roundUpUsdc((maintenance * ARM_RESERVE_PER_MILLE) / SCORE_SCALE), available);
    const shortfall = need - state.instant;
    const moved = shortfall > 0n ? min(roundUpUsdc(shortfall), roundDownUsdc(state.lend)) : 0n;
    state.lend -= moved;
    state.instant += moved;
    state.armedNeed = need;
    const tip = moved > 0n ? payTip(state, TIP_BASE) : 0n;
    const why = state.storm && current < BigInt(DEFAULT_POLICY.armScore) ? "Storm Mode is on" : `the score reached ${current}`;
    log(
      state,
      "info",
      `Prepared: ${usdc(need)} ready for the next rescue`,
      `Because ${why}, a keeper made sure the next rescue does not wait on Jupiter Lend. ${moved > 0n ? `It moved ${usdc(moved)} from Jupiter Lend to the instant tier and earned ${usdc(tip)}.` : "The instant tier already held enough, so nothing moved."}`,
      "arm: withdraws from Jupiter Lend into the reserve's instant tier, never more than the position's limit and the weekly loss limit allow. The money stays yours, inside the reserve.",
    );
    return true;
  }
  if (!wants && state.armedNeed > 0n) {
    const relent = disarm(state);
    log(
      state,
      "info",
      "Preparation cleared",
      `The score is ${current}, well under ${DEFAULT_POLICY.armScore}, so nothing needs to stay prepared. ${relent > 0n ? `A keeper lent ${usdc(relent)} back to Jupiter Lend, for no tip.` : "Nothing extra sat in the instant tier, so nothing moved."}`,
      "arm: clears the prepared amount and lends the money no longer prepared back to Jupiter Lend, keeping your instant share.",
    );
    return true;
  }
  return false;
}

/** Clears the prepared amount and, as `instant_surplus` in `arm.rs`, lends the instant money above the owner's instant share of
the reserve back to Jupiter Lend, for no tip. Returns the amount lent back. */
function disarm(state: DemoState): bigint {
  state.armedNeed = 0n;
  const instantShare = ((state.instant + state.lend) * (BPS - BigInt(DEFAULT_POLICY.lendShareBps))) / BPS;
  const relent = roundDownUsdc(max(state.instant - instantShare, 0n));
  state.instant -= relent;
  state.lend += relent;
  return relent;
}

/** Unliq's share of the subaccount's collateral, as the program's settle counts it: only money above the trader's own record from
before the first rescue, at most what was drawn, so rescue money absorbs a loss first. */
function unliqShare(state: DemoState): bigint {
  return min(state.drawn, max(state.collateral - state.collateralBefore, 0n));
}

/** Settles a closed position: Unliq's share goes back to the cross account, the rest of the margin back to the trader. */
function settle(state: DemoState) {
  const moved = state.collateral;
  const back = unliqShare(state);
  const lost = state.drawn - back;
  state.onVenue += back;
  state.balance += moved - back;
  state.returned += back;
  state.collateral = 0n;
  state.drawn = 0n;
  state.collateralBefore = 0n;
  state.windowStart = null;
  if (lost > 0n) state.losses.push({ clock: state.clock, amount: lost });
  const fee = chargeSaveFee(state, back);
  const tip = payTip(state, TIP_BASE);
  log(
    state,
    lost > 0n ? "bad" : "good",
    lost > 0n ? `Settled: ${usdc(lost)} of rescue money did not come back` : `Settled: all ${usdc(back)} of rescue money came back`,
    `The closed subaccount held ${usdc(moved)}. ${usdc(back)} goes back to Unliq's record in your cross account${moved > back ? ` and ${usdc(moved - back)} is your own margin, back in your balance` : ""}.${lost > 0n ? ` ${usdc(lost)} counts against the weekly loss limit for ${TERMS.lossWindowDays} days.` : ""} A ${usdc(fee)} save fee (${TERMS.rescueFee} of the money that came back) was charged. The keeper earned ${usdc(tip)}.`,
    "sweep on a closed position: Phoenix moves the subaccount's idle collateral to your cross account at once, no safe window needed.",
  );
}

/** Ends the open position (closed by the trader or liquidated by Phoenix) and returns its money. */
function endPosition(state: DemoState, outcome: DemoTrade["outcome"]) {
  const position = state.position!;
  const { effective } = demoMargin(state);
  state.collateral = max(effective, 0n);
  state.trades.push({
    id: state.trades.length + 1,
    side: position.side,
    size: position.size,
    entry: position.entry,
    exit: state.price,
    pnl: state.collateral - unliqShare(state) - position.margin,
    outcome,
  });
  state.position = null;
  state.worstPrice = null;
  if (state.drawn > 0n) settle(state);
  else {
    state.balance += state.collateral;
    state.collateral = 0n;
  }
  /** With the position gone the keeper's next `arm` clears what was prepared and lends it back. */
  if (state.armedNeed > 0n) disarm(state);
}

/** One full safe window: return as much rescue money as keeps the score at 500 or better. */
function sweep(state: DemoState) {
  const { maintenance, effective } = demoMargin(state);
  const keep = (maintenance * SCORE_SCALE + SWEEP_POST_SCORE - 1n) / SWEEP_POST_SCORE;
  const freed = min(state.drawn, min(max(effective - keep, 0n), state.collateral));
  state.windowStart = null;
  if (freed <= 0n) return;
  state.collateral -= freed;
  state.onVenue += freed;
  state.drawn -= freed;
  if (state.drawn === 0n) state.collateralBefore = 0n;
  state.returned += freed;
  state.sweeps += 1;
  const fee = chargeSaveFee(state, freed);
  const tip = payTip(state, TIP_BASE);
  mark(state, "sweep", `−${formatUsdc(freed)}`);
  log(
    state,
    "good",
    `Sweep: ${usdc(freed)} went back to your cross account`,
    `After a full ${TERMS.sweepWindowNoun} of safe samples, the rescue money left the position and its limit freed up again.${state.drawn > 0n ? ` ${usdc(state.drawn)} stays in to keep the score at ${SWEEP_POST_SCORE} or better and waits for the next window.` : ""} Save fee ${usdc(fee)} (${TERMS.rescueFee}, charged only on rescue money that came back). The keeper that kept the ${TERMS.sweepWindowNoun} of safety samples earned the ${usdc(tip)} sweep tip; the samples themselves cost you nothing.`,
    `observe, every ${TERMS.sampleSpacingMinutes} minutes and at once whenever the score crosses ${TERMS.safeScore} (free, program-read samples), then sweep: Phoenix WithdrawToTargetLeverage moves the money to your cross account. Your next rescue uses this money first, or you can re-lend it into the reserve.`,
  );
}

function trackWindow(state: DemoState) {
  const current = demoMargin(state).score;
  if (state.drawn > 0n && current !== null && current <= SWEEP_PASS_SCORE) state.windowStart ??= state.clock;
  else state.windowStart = null;
}

/** Phoenix liquidates once effective collateral is at or under maintenance margin. */
function liquidate(state: DemoState): boolean {
  const { maintenance, effective } = demoMargin(state);
  if (!state.position || effective > maintenance) return false;
  const side = state.position.side;
  state.liquidations += 1;
  mark(state, "liquidation", "Liquidated");
  log(
    state,
    "bad",
    `Phoenix liquidated your ${side} at ${dollars(state.price)}`,
    state.attached ? "The rescue money was spent and nothing more could be added, so Phoenix closed the position." : "No Unliq reserve protected this position, so nothing topped the margin up and Phoenix closed it.",
    "Phoenix's liquidator: not an Unliq instruction.",
  );
  endPosition(state, "liquidated");
  return true;
}

/** Runs the simulated keeper's rescue and arm steps until neither acts, then tracks the safe window and lets Phoenix liquidate. */
function runKeeper(state: DemoState) {
  for (let step = 0; step < MAX_KEEPER_ACTIONS && state.attached && state.position; step += 1) {
    if (rescue(state) || arm(state)) continue;
    break;
  }
  trackWindow(state);
  liquidate(state);
}

function movePrice(state: DemoState, to: number, quiet: boolean) {
  const from = state.price;
  beginPoint(state);
  if (!quiet) log(state, "info", `BTC moves from ${dollars(from)} to ${dollars(to)}`, "The keeper sees every level on the way.", null);
  const steps = Math.max(1, Math.ceil(Math.abs(to - from) / PATH_STEP_USD));
  for (let index = 1; index <= steps; index += 1) {
    state.price = from + ((to - from) * index) / steps;
    if (state.position && state.worstPrice !== null) state.worstPrice = state.position.side === "long" ? Math.min(state.worstPrice, state.price) : Math.max(state.worstPrice, state.price);
    runKeeper(state);
  }
  state.price = to;
  endPoint(state);
}

function wait(state: DemoState, seconds: number) {
  const end = state.clock + seconds;
  beginPoint(state);
  const hours = seconds / 3600;
  const span = hours >= 24 ? `${hours / 24} day${hours === 24 ? "" : "s"}` : `${hours} hour${hours === 1 ? "" : "s"}`;
  log(state, "info", `${span} ${span.startsWith("1 ") ? "passes" : "pass"}`, "Simulated time moves forward; the price stays where it is.", null);
  while (state.windowStart !== null && state.position && state.windowStart + WINDOW_SECS <= end) {
    state.clock = state.windowStart + WINDOW_SECS;
    sweep(state);
    trackWindow(state);
  }
  state.clock = end;
  runKeeper(state);
  endPoint(state);
}

function open(state: DemoState, side: DemoSide, marginUsd: number, leverage: number) {
  const margin = usdToAtoms(marginUsd);
  if (state.position) return log(state, "warn", "One position at a time", "Close the open position before opening another; the demo has one isolated subaccount.", null);
  if (!(marginUsd >= DEMO_MARKET.minMargin) || margin > state.balance) return log(state, "warn", "Order rejected", `Margin must be between ${DEMO_MARKET.minMargin} USDC and your balance of ${usdc(state.balance)}.`, null);
  if (!(leverage >= 1 && leverage <= DEMO_MARKET.maxLeverage)) return log(state, "warn", "Order rejected", `Leverage must be between 1x and ${DEMO_MARKET.maxLeverage}x on this market.`, null);
  const size = Math.floor((marginUsd * leverage) / state.price / DEMO_MARKET.lotSize) * DEMO_MARKET.lotSize;
  if (size < DEMO_MARKET.lotSize) return log(state, "warn", "Order rejected", `That order is smaller than one lot (${DEMO_MARKET.lotSize} BTC).`, null);
  state.balance -= margin;
  state.collateral = margin;
  const position: DemoPosition = { side, size: roundLots(size), entry: state.price, leverage, margin, unprotectedLiquidation: 0 };
  position.unprotectedLiquidation = liquidationPrice(position, margin)!;
  state.position = position;
  state.worstPrice = state.price;
  mark(state, "open", side === "long" ? "Long" : "Short");
  log(
    state,
    "info",
    `You opened a ${size.toFixed(4)} BTC ${side} at ${dollars(state.price)}`,
    `${usdc(margin)} of margin at ${leverage}x in an isolated subaccount. Phoenix liquidates it at ${dollars(position.unprotectedLiquidation)} unless something adds margin.${state.attached ? " Unliq protects this subaccount." : " Unliq does not protect it yet."}`,
    "Phoenix: your own market order. Unliq never places or opens trades for you.",
  );
  runKeeper(state);
}

function close(state: DemoState) {
  if (!state.position) return;
  const position = state.position;
  const { effective } = demoMargin(state);
  mark(state, "close", "Closed");
  log(state, "info", `You closed your ${position.side} at ${dollars(state.price)}`, `The reduce-only order realized the profit or loss; the subaccount held ${usdc(max(effective, 0n))}.`, "Phoenix: your own reduce-only market order.");
  endPosition(state, "closed");
}

function attach(state: DemoState, depositUsd: number, limitUsd: number) {
  if (state.attached) return;
  const deposit = usdToAtoms(depositUsd);
  const escrow = usdToAtoms(DEMO_DEFAULTS.escrow);
  if (!(depositUsd >= DEMO_DEFAULTS.minDeposit) || deposit + escrow > state.balance || !(limitUsd >= 0)) {
    return log(state, "warn", "Protection not set up", `The reserve needs at least ${DEMO_DEFAULTS.minDeposit} USDC plus the ${usdc(escrow)} tip escrow, within your balance of ${usdc(state.balance)}.`, null);
  }
  state.balance -= deposit + escrow;
  state.attached = true;
  state.lend = (deposit * BigInt(DEFAULT_POLICY.lendShareBps)) / BPS;
  state.instant = deposit - state.lend;
  state.escrow = escrow;
  state.limit = usdToAtoms(limitUsd);
  log(
    state,
    "good",
    `Protected: a ${usdc(deposit)} reserve watches your subaccount`,
    `${usdc(state.lend)} earns in Jupiter Lend, ${usdc(state.instant)} stays instant, and ${usdc(escrow)} pays keeper tips. The position may receive at most ${usdc(state.limit)} in total.`,
    `One signature, one transaction: Phoenix CreatePermission and SetPermission (Unliq's guard may deposit and move collateral between your Phoenix accounts, never withdraw; ${TERMS.permissionDays} days or ${TERMS.permissionActions} actions), init_ledger, deposit. Then set_unit sets the limit.`,
  );
  runKeeper(state);
}

/** Applies one event and lets the simulated keeper and Phoenix react; returns a new state. */
export function applyDemoEvent(previous: DemoState, event: DemoEvent): DemoState {
  const state = structuredClone(previous);
  switch (event.kind) {
    case "open":
      open(state, event.side, event.marginUsd, event.leverage);
      break;
    case "close":
      close(state);
      break;
    case "attach":
      attach(state, event.depositUsd, event.limitUsd);
      break;
    case "price":
      movePrice(state, event.to, event.quiet ?? false);
      break;
    case "announce": {
      const change = ((event.to - event.from) / event.from) * 100;
      log(state, "info", `You pushed BTC ${change < 0 ? "down" : "up"} ${Math.abs(change).toFixed(1)}%: ${dollars(event.from)} to ${dollars(event.to)}`, "The keeper sees every price on the way.", null);
      break;
    }
    case "wait":
      wait(state, event.seconds);
      break;
    case "weeklyLimit":
      state.weeklyLimit = usdToAtoms(event.usd);
      log(
        state,
        "info",
        event.usd > 0 ? `Weekly loss limit set to ${usdc(state.weeklyLimit)}` : "Weekly loss limit turned off",
        `Money Unliq has in your positions plus money that did not come back in the last ${TERMS.lossWindowDays} days must stay under this limit. Once it is reached, Unliq stops adding money.`,
        "set_policy: signed by you.",
      );
      runKeeper(state);
      break;
    case "earlyTrigger":
      state.earlyTrigger = event.on;
      log(state, "info", event.on ? "Early trigger on" : "Early trigger off", event.on ? `Rescues now start just below Phoenix's order-cancel tier (${TERMS.cancelTierScore}) instead of at ${DEFAULT_POLICY.triggerScore}.` : `Rescues start at score ${DEFAULT_POLICY.triggerScore} again.`, "set_policy: signed by you.");
      runKeeper(state);
      break;
    case "storm":
      state.storm = event.on;
      log(
        state,
        "info",
        event.on ? "Storm Mode on" : "Storm Mode off",
        event.on ? `You marked a scheduled event (for example a rate decision). From ${TERMS.stormLeadMinutes} minutes before it until it ends, the next rescue is kept ready whatever the score.` : "The event window has ended.",
        "set_policy: signed by you, with the event's start and end times.",
      );
      runKeeper(state);
      break;
  }
  return state;
}
