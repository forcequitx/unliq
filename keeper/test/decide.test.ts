import { describe, expect, it } from "vitest";
import { address, type Address } from "@solana/kit";
import { effectiveTrigger, type Ledger, type Unit } from "@unliq/client";

import { candidateActions, changesNothing, highestWorkingTarget, sweepOutcome, type SweepOutcome, type UnitView } from "../src/decide";

const key: Address = address("11111111111111111111111111111111");

const ledger = {
  armScore: 600,
  triggerScore: 800,
  targetScore: 500,
  sweepWindowSecs: 300,
  weeklyLimit: 0n,
  drawnTotal: 0n,
  armedNeedTotal: 41_000_000n,
  lossLastDay: 0n,
  lossByDay: [0n, 0n, 0n, 0n, 0n, 0n, 0n],
} as Ledger;

function unit(overrides: Partial<Unit> = {}): Unit {
  return {
    owner: key,
    ledger: key,
    trader: key,
    pythFeed: key,
    pythAssetId: 0,
    cap: 450_000_000n,
    pin: 0n,
    drawn: 0n,
    armedNeed: 0n,
    allowanceInUse: 0n,
    lastRescueTs: 0n,
    windowStartTs: 0n,
    lastSampleTs: 0n,
    windowKeeperUsdc: key,
    subaccount: 1,
    collateralBefore: 0n,
    ...overrides,
  };
}

const btc = { assetId: 0, afterHours: false, reopen: false };
const view = (overrides: Partial<UnitView>): UnitView => ({ ledger, unit: unit(), score: 500n, trigger: 800n, storm: false, assets: [btc], nowSecs: 10_000, instant: ledger.armedNeedTotal, ...overrides });

describe("candidateActions", () => {
  it("does nothing for a healthy, unarmed unit", () => {
    expect(candidateActions(view({ score: 450n }))).toEqual([]);
  });

  it("arms between the arm and trigger scores", () => {
    expect(candidateActions(view({ score: 650n }))).toEqual(["arm"]);
  });

  it("tops an armed unit back up once a rescue, lock or withdrawal spent the instant tier", () => {
    const armed = unit({ armedNeed: 41_000_000n });
    expect(candidateActions(view({ score: 650n, unit: armed }))).toEqual([]);
    expect(candidateActions(view({ score: 650n, unit: armed, instant: 40_000_000n }))).toEqual(["arm"]);
  });

  it("disarms once the score falls more than 50 below the arm level, not while it hovers just under it", () => {
    expect(candidateActions(view({ score: 550n, unit: unit({ armedNeed: 41_000_000n }) }))).toEqual([]);
    expect(candidateActions(view({ score: 549n, unit: unit({ armedNeed: 41_000_000n }) }))).toEqual(["arm"]);
    expect(candidateActions(view({ score: 450n, unit: unit({ armedNeed: 41_000_000n }) }))).toEqual(["arm"]);
  });

  it("pre-arms a healthy unit during a Storm Mode event and keeps it armed until the event ends", () => {
    expect(candidateActions(view({ score: 300n, storm: true }))).toEqual(["arm"]);
    expect(candidateActions(view({ score: 300n, storm: true, unit: unit({ armedNeed: 41_000_000n }) }))).toEqual([]);
    expect(candidateActions(view({ score: 300n, storm: false, unit: unit({ armedNeed: 41_000_000n }) }))).toEqual(["arm"]);
    expect(candidateActions(view({ score: 300n, storm: true, assets: [] }))).toEqual([]);
  });

  it("disarms a unit whose positions are gone, even with no positive collateral or during Storm Mode", () => {
    const armed = unit({ armedNeed: 41_000_000n });
    expect(candidateActions(view({ score: null, assets: [], unit: armed }))).toEqual(["arm"]);
    expect(candidateActions(view({ score: 0n, storm: true, assets: [], unit: armed }))).toEqual(["arm"]);
  });

  it("does not send an arm the program would turn into a no-op once the cap or the weekly limit is spent", () => {
    const spentLimit = { ...ledger, weeklyLimit: 100_000_000n, drawnTotal: 100_000_000n };
    expect(candidateActions(view({ score: 650n, ledger: spentLimit }))).toEqual([]);
    expect(candidateActions(view({ score: 650n, unit: unit({ drawn: 450_000_000n, lastSampleTs: 9_990n }) }))).toEqual([]);
    expect(candidateActions(view({ score: 650n, ledger: spentLimit, unit: unit({ armedNeed: 41_000_000n }) }))).toEqual(["arm"]);
    expect(candidateActions(view({ score: 650n, ledger: { ...ledger, weeklyLimit: 100_000_000n, drawnTotal: 60_000_000n } }))).toEqual(["arm"]);
  });

  it("rescues past the trigger", () => {
    expect(candidateActions(view({ score: 850n }))).toEqual(["rescue", "arm"]);
    expect(candidateActions(view({ score: 920n }))).toEqual(["rescue", "arm"]);
  });

  it("rescues from the early trigger the program computes, below Phoenix's cancel tier", () => {
    const trigger = effectiveTrigger({ ...ledger, earlyTrigger: true }, 500n, 750n);
    expect(trigger).toBe(641n);
    expect(candidateActions(view({ score: 650n, trigger }))).toEqual(["rescue", "arm"]);
  });

  it("respects rescue pacing below 900 but not above", () => {
    const recent = unit({ lastRescueTs: 9_800n, armedNeed: 1n });
    expect(candidateActions(view({ score: 850n, unit: recent }))).toEqual([]);
    expect(candidateActions(view({ score: 910n, unit: recent }))).toEqual(["rescue"]);
  });

  it("locks only while every held market is closed, the cap and the weekly limit leave room, and no rescue or lock was just made", () => {
    const closed = { assetId: 1, afterHours: true, reopen: false };
    expect(candidateActions(view({ score: 300n, assets: [closed] }))).toEqual(["lock"]);
    expect(candidateActions(view({ score: 300n, assets: [closed], unit: unit({ drawn: 450_000_000n, lastSampleTs: 9_990n }) }))).toEqual([]);
    expect(candidateActions(view({ score: 300n, assets: [closed], ledger: { ...ledger, weeklyLimit: 100_000_000n, drawnTotal: 100_000_000n } }))).toEqual([]);
    expect(candidateActions(view({ score: 850n, assets: [btc, closed] }))).toEqual(["rescue", "arm"]);
    expect(candidateActions(view({ score: 850n, assets: [closed] }))).toEqual(["rescue", "arm", "lock"]);
    expect(candidateActions(view({ score: 300n, assets: [closed], unit: unit({ lastRescueTs: 9_800n }) }))).toEqual([]);
  });

  it("samples every 15 minutes while the window holds, at once when the score crosses 400, and sweeps after a full window", () => {
    const hourLedger = { ...ledger, sweepWindowSecs: 3_600 };
    const open = (lastSampleTs: bigint) => unit({ drawn: 43_000_000n, windowStartTs: 9_000n, lastSampleTs });
    expect(candidateActions(view({ score: 300n, unit: unit({ drawn: 43_000_000n, lastSampleTs: 9_970n }) }))).toEqual(["observe"]);
    expect(candidateActions(view({ score: 300n, ledger: hourLedger, unit: open(9_200n) }))).toEqual([]);
    expect(candidateActions(view({ score: 300n, ledger: hourLedger, unit: open(9_100n) }))).toEqual(["observe"]);
    expect(candidateActions(view({ score: 450n, ledger: hourLedger, unit: open(9_970n) }))).toEqual(["observe"]);
    expect(candidateActions(view({ score: 300n, ledger: hourLedger, unit: open(9_970n), assets: [{ ...btc, afterHours: true }] }))).toContain("observe");
    expect(candidateActions(view({ score: 300n, ledger: hourLedger, unit: open(9_970n), assets: [{ ...btc, reopen: true }] }))).toContain("observe");
    expect(candidateActions(view({ score: 300n, unit: unit({ drawn: 43_000_000n, lastSampleTs: 9_970n }), assets: [{ ...btc, reopen: true }] }))).toEqual([]);
    expect(candidateActions(view({ score: 450n, unit: unit({ drawn: 43_000_000n, lastSampleTs: 9_000n }) }))).toEqual([]);
    const windowDone = unit({ drawn: 43_000_000n, windowStartTs: 9_600n, lastSampleTs: 9_940n });
    expect(candidateActions(view({ score: 300n, unit: windowDone }))).toEqual(["sweep"]);
    const windowElapsedUnproven = unit({ drawn: 43_000_000n, windowStartTs: 9_600n, lastSampleTs: 9_700n });
    expect(candidateActions(view({ score: 300n, unit: windowElapsedUnproven }))).toEqual(["observe"]);
  });

  it("settles a closed position at once, without a window or a passing score", () => {
    expect(candidateActions(view({ score: null, assets: [], unit: unit({ drawn: 43_000_000n }) }))).toEqual(["sweep"]);
  });

  it("leaves a cross-account unit with open positions to settle once they close", () => {
    const crossWindowDone = unit({ subaccount: 0, drawn: 43_000_000n, windowStartTs: 9_600n, lastSampleTs: 9_940n });
    expect(candidateActions(view({ score: 300n, unit: crossWindowDone }))).toEqual([]);
    expect(candidateActions(view({ score: 300n, unit: crossWindowDone, assets: [] }))).toEqual(["sweep"]);
  });
});

describe("changesNothing", () => {
  it("drops an arm whose simulation logs no arm event, and never drops another action", () => {
    expect(changesNothing("arm", [])).toBe(true);
    expect(changesNothing("arm", [{ kind: "observe" }])).toBe(true);
    expect(changesNothing("arm", [{ kind: "arm" }])).toBe(false);
    expect(changesNothing("rescue", [])).toBe(false);
    expect(changesNothing("sweep", [])).toBe(false);
    expect(changesNothing("lock", [])).toBe(false);
  });

  it("keeps an arm whose simulation log is missing or cut off, since the event may have been dropped", () => {
    expect(changesNothing("arm", null)).toBe(false);
  });
});

describe("highestWorkingTarget", () => {
  /** The program's answer for a position whose accepted range is [from, to] bps. */
  const range = (from: bigint, to: bigint) => async (target: bigint) => (target < from ? "low" : target > to ? "high" : "ok") as SweepOutcome;

  it("finds the top of a narrow accepted range between two whole leverages", async () => {
    const found = await highestWorkingTarget(range(155_000n, 165_000n));
    expect(found! <= 165_000n && found! >= 164_900n).toBe(true);
  });

  it("finds a range that starts at 1x", async () => {
    const found = await highestWorkingTarget(range(0n, 30_000n));
    expect(found! <= 30_000n && found! >= 29_900n).toBe(true);
  });

  it("returns null when every target moves too much, or the sweep fails for another reason", async () => {
    expect(await highestWorkingTarget(async () => "high")).toBeNull();
    expect(await highestWorkingTarget(async () => "fail")).toBeNull();
  });

  it("maps the program's refusals to a direction", () => {
    const errors = ["SweepNotFull", "NothingOutstanding", "SweepMovedNothing", "SweepLeftScoreHigh", "SweepMovedTooMuch", "SweepWindowIncomplete"];
    expect(errors.map((error) => sweepOutcome(error))).toEqual(["low", "low", "low", "high", "high", "fail"]);
  });
});
