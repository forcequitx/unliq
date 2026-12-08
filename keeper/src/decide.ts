import { ARM_RELEASE_BAND, PACING_BYPASS_SCORE, RESCUE_PACING_SECS, SAMPLE_GAP_LIMIT_SECS, SAMPLE_SPACING_SECS, SWEEP_PASS_SCORE, weeklyHeadroom, type Ledger, type Unit, type UnliqEvent } from "@unliq/client";

/** A held market's session: `afterHours` alone allows a lock; after hours or reopening, no sample counts as safe. */
export type HeldAsset = { assetId: number; afterHours: boolean; reopen: boolean };

export type UnitView = {
  ledger: Ledger;
  unit: Unit;
  /** Phoenix's score for the subaccount; null when effective collateral is not positive. */
  score: bigint | null;
  /** Score at which the program rescues this unit (`effectiveTrigger`: the owner's trigger, or the early trigger). */
  trigger: bigint;
  /** The owner's Storm Mode event window is open (`stormActive`): arm whatever the score. */
  storm: boolean;
  assets: HeldAsset[];
  nowSecs: number;
  /** The reserve's instant tier (`instantBalance`); an armed unit is armed again when it falls below the ledger's armed total. */
  instant: bigint;
};

export type ActionKind = "lock" | "rescue" | "arm" | "sweep" | "observe";

/** Actions worth simulating for one unit, in the order they are tried: rescue, arm, sweep, sample, lock. A sweep goes before its
sample, since a queued sample ends the unit's turn. The program re-checks every condition; this only skips transactions that fail. */
export function candidateActions(view: UnitView): ActionKind[] {
  const { ledger, unit, assets, nowSecs } = view;
  /** A null score means no positive collateral, the most dangerous state, so it counts as above every threshold. */
  const score = view.score ?? BigInt(Number.MAX_SAFE_INTEGER);
  const now = BigInt(nowSecs);
  const actions: ActionKind[] = [];
  const hasPositions = assets.length > 0;

  /** The program draws, arms and locks at most what the unit's limit and the weekly loss limit still allow. */
  const limitLeft = weeklyHeadroom(ledger, nowSecs);
  const capLeft = unit.cap > unit.drawn ? unit.cap - unit.drawn : 0n;
  const room = limitLeft === null || capLeft < limitLeft ? capLeft : limitLeft;

  /** Rescues and locks share the program's pacing gap, which a score of `PACING_BYPASS_SCORE` or more skips. */
  const paced = unit.lastRescueTs !== 0n && now - unit.lastRescueTs < BigInt(RESCUE_PACING_SECS) && score < PACING_BYPASS_SCORE;
  if (hasPositions && score >= view.trigger && !paced) {
    actions.push("rescue");
  }
  const armed = unit.armedNeed > 0n;
  /** As `arm.rs`: an armed unit stays armed until its score is more than `ARM_RELEASE_BAND` below the arm score. */
  const wantsArm = score >= BigInt(ledger.armScore) || view.storm || (armed && score + ARM_RELEASE_BAND >= BigInt(ledger.armScore));
  /** Arm prepares a unit, tops the instant tier back up to the ledger's armed total after a rescue, lock or withdrawal spent it, and
  clears the need of a unit that no longer wants arming or has no room or position left (`arm.rs`). An arm with nothing to move or
  change is not sent. */
  const shortOfArmed = view.instant < ledger.armedNeedTotal;
  if ((hasPositions && wantsArm && room > 0n && (!armed || shortOfArmed)) || (armed && (!hasPositions || !wantsArm || room === 0n))) {
    actions.push("arm");
  }
  /** A closed position settles at once (`settle_closed` needs no safe window); a cross-account unit settles only that way, so its
  window never leads to a sweep while it holds positions. */
  if (unit.drawn > 0n && !hasPositions) {
    actions.push("sweep");
  } else if (unit.drawn > 0n && unit.subaccount !== 0) {
    const window = BigInt(ledger.sweepWindowSecs);
    const windowOpen = unit.windowStartTs !== 0n;
    /** The program needs passing samples spanning a full window, from the one that opened it to the latest. */
    const windowComplete = windowOpen && unit.lastSampleTs - unit.windowStartTs >= window && now - unit.lastSampleTs <= BigInt(SAMPLE_GAP_LIMIT_SECS);
    if (windowComplete) actions.push("sweep");
    const safeNow = view.score !== null && view.score <= SWEEP_PASS_SCORE && !assets.some((asset) => asset.afterHours || asset.reopen);
    const windowElapsed = windowOpen && now - unit.windowStartTs >= window && !windowComplete;
    const sampleDue = unit.lastSampleTs === 0n || now - unit.lastSampleTs >= BigInt(SAMPLE_SPACING_SECS) || windowElapsed;
    if (safeNow ? !windowOpen || sampleDue : windowOpen) actions.push("observe");
  }
  /** The program locks only while every held market is in its closed period. */
  if (hasPositions && assets.every((asset) => asset.afterHours) && room > 0n && !paced) {
    actions.push("lock");
  }
  return actions;
}

/** Whether a simulated `action` would leave the chain as it is. `arm.rs` logs an arm event whenever the armed need changes or
money moves, so an arm that would log none (a top-up while Jupiter Lend can release no whole USDC) is not worth its fee; every
other action changes state or fails. Null `events` (a missing or cut-off log) prove nothing, so the action counts as a change. */
export function changesNothing(action: ActionKind, events: readonly Pick<UnliqEvent, "kind">[] | null): boolean {
  return action === "arm" && events !== null && !events.some((event) => event.kind === "arm");
}

/** How a simulated sweep at one target leverage turned out: accepted, moving too little, moving too much, or failing for
another reason. A higher target keeps less collateral in the subaccount, so it moves more. */
export type SweepOutcome = "ok" | "low" | "high" | "fail";

/** Maps the program's refusal to the direction the target must move. */
export function sweepOutcome(error: string): SweepOutcome {
  if (error === "NothingOutstanding" || error === "SweepMovedNothing" || error === "SweepNotFull") return "low";
  if (error === "SweepLeftScoreHigh" || error === "SweepMovedTooMuch") return "high";
  return "fail";
}

const SWEEP_TARGET_MIN_BPS = 10_000n;
const SWEEP_TARGET_MAX_BPS = 1_000_000n;
const SWEEP_TARGET_RESOLUTION_BPS = 100n;

/** Highest target leverage (bps), from 1x to 100x, whose sweep the program accepts: a bisection steered by each refusal's
direction, so a narrow accepted range between any two leverages is still found in at most 16 simulations. */
export async function highestWorkingTarget(simulateAt: (targetBps: bigint) => Promise<SweepOutcome>): Promise<bigint | null> {
  const top = await simulateAt(SWEEP_TARGET_MAX_BPS);
  if (top === "ok") return SWEEP_TARGET_MAX_BPS;
  if (top !== "high") return null;
  const bottom = await simulateAt(SWEEP_TARGET_MIN_BPS);
  if (bottom === "fail" || bottom === "high") return null;
  let best: bigint | null = bottom === "ok" ? SWEEP_TARGET_MIN_BPS : null;
  /** From here `low` is never "high" and `high` always is; the accepted range lies between them. */
  let low = SWEEP_TARGET_MIN_BPS;
  let high = SWEEP_TARGET_MAX_BPS;
  while (high - low > SWEEP_TARGET_RESOLUTION_BPS) {
    const middle = (low + high) / 2n;
    const outcome = await simulateAt(middle);
    if (outcome === "fail") return best;
    if (outcome === "high") high = middle;
    else {
      if (outcome === "ok") best = middle;
      low = middle;
    }
  }
  return best;
}
