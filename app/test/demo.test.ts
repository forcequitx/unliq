import { describe, expect, it } from "vitest";

import {
  applyDemoEvent,
  demoMargin,
  demoTrigger,
  initialDemo,
  liquidationPrice,
  pastUnprotectedLiquidation,
  weeklyHeadroomLeft,
  weeklyInUse,
  type DemoEvent,
  type DemoState,
} from "../src/lib/demo";

const USDC = 1_000_000n;
const run = (...events: DemoEvent[]) => events.reduce(applyDemoEvent, initialDemo());
const long: DemoEvent = { kind: "open", side: "long", marginUsd: 400, leverage: 12.5 };
const short: DemoEvent = { kind: "open", side: "short", marginUsd: 400, leverage: 12.5 };
const protect: DemoEvent = { kind: "attach", depositUsd: 300, limitUsd: 150 };
const scoreOf = (title: string) => Number(title.match(/score (\d+)/)![1]);
/** Every unit of Unliq money: the reserve, the escrow, money in the position or the cross account, or paid out or lost. */
const unliqMoney = (state: DemoState) =>
  state.instant + state.lend + state.escrow + state.drawn + state.onVenue + (state.fees - state.feesOwed) + state.tips + state.losses.reduce((sum, loss) => sum + loss.amount, 0n);

describe("trading without Unliq", () => {
  it("opens a 0.05 BTC long from 400 USDC at 12.5x and shows Phoenix's liquidation price", () => {
    const state = run(long);
    expect(state.position!.size).toBeCloseTo(0.05, 8);
    expect(Math.round(state.position!.unprotectedLiquidation)).toBe(93_165);
    expect(state.balance).toBe(600n * USDC);
    expect(demoMargin(state).score).toBe(156n);
  });

  it("is liquidated by a wick that a protected position survives", () => {
    const state = run(long, { kind: "price", to: 92_900 });
    expect(state.position).toBeNull();
    expect(state.liquidations).toBe(1);
    expect(state.trades[0]!.outcome).toBe("liquidated");
    expect(state.markers.some((marker) => marker.kind === "liquidation")).toBe(true);
  });

  it("validates orders", () => {
    expect(run({ kind: "open", side: "long", marginUsd: 2_000, leverage: 10 }).position).toBeNull();
    expect(run({ kind: "open", side: "long", marginUsd: 100, leverage: 41 }).position).toBeNull();
    const twice = run(long, { kind: "open", side: "short", marginUsd: 100, leverage: 5 });
    expect(twice.position!.side).toBe("long");
    expect(twice.log.at(-1)!.title).toBe("One position at a time");
  });
});

describe("trading with Unliq", () => {
  it("prepares at 600 and rescues a long before Phoenix's threshold", () => {
    const prepared = run(long, protect, { kind: "price", to: 93_800 });
    expect(prepared.armedNeed).toBeGreaterThan(0n);
    expect(prepared.rescues).toBe(0);
    const state = applyDemoEvent(prepared, { kind: "price", to: 92_900 });
    expect(state.position).not.toBeNull();
    expect(state.rescues).toBeGreaterThan(0);
    const at = scoreOf(state.log.find((entry) => entry.title.startsWith("Rescue"))!.title);
    expect(at).toBeGreaterThanOrEqual(800);
    expect(at).toBeLessThan(1000);
    expect(pastUnprotectedLiquidation(state)).toBe(true);
    expect(liquidationPrice(state.position, state.collateral)!).toBeLessThan(92_900);
    expect(state.markers.some((marker) => marker.kind === "rescue")).toBe(true);
  });

  it("lends the prepared money back to Jupiter Lend once it is no longer needed", () => {
    const prepared = run({ kind: "open", side: "long", marginUsd: 400, leverage: 30 }, protect, { kind: "storm", on: true });
    expect(prepared.armedNeed).toBeGreaterThan(0n);
    const cleared = applyDemoEvent(prepared, { kind: "storm", on: false });
    expect(cleared.armedNeed).toBe(0n);
    const instantShare = ((cleared.instant + cleared.lend) * 2_000n) / 10_000n;
    expect(cleared.instant - instantShare).toBeLessThan(USDC);
    expect(cleared.lend).toBeGreaterThan(prepared.lend);
    expect(cleared.log.at(-1)!.detail).toContain("lent");
    expect(unliqMoney(cleared)).toBe(301n * USDC);
  });

  it("rescues a short the same way when the price rises", () => {
    const bare = run(short, { kind: "price", to: 107_100 });
    expect(bare.liquidations).toBe(1);
    const state = run(short, protect, { kind: "price", to: 107_100 });
    expect(state.position).not.toBeNull();
    expect(state.rescues).toBeGreaterThan(0);
    expect(pastUnprotectedLiquidation(state)).toBe(true);
    expect(liquidationPrice(state.position, state.collateral)!).toBeGreaterThan(107_100);
  });

  it("sweeps the rescue money back after a safe hour and charges the 0.5% fee then", () => {
    const state = run(long, protect, { kind: "price", to: 92_900 }, { kind: "price", to: 96_000 }, { kind: "wait", seconds: 3_600 });
    expect(state.drawn).toBe(0n);
    expect(state.sweeps).toBe(1);
    expect(state.returned).toBe(state.rescued);
    expect(state.fees).toBe((state.rescued * 50n) / 10_000n);
  });

  it("uses cross money first and stops adding money at the weekly limit", () => {
    const swept = run(long, protect, { kind: "price", to: 92_900 }, { kind: "price", to: 96_000 }, { kind: "wait", seconds: 3_600 }, { kind: "weeklyLimit", usd: 60 });
    const state = applyDemoEvent(swept, { kind: "price", to: 92_000 });
    const firstRescue = state.log.slice(swept.log.length).find((entry) => entry.title.startsWith("Rescue"))!;
    expect(firstRescue.detail).toContain("already in your cross account");
    expect(weeklyInUse(state)).toBeLessThanOrEqual(60n * USDC);
  });

  it("settles on close: rescue money back to Unliq, the rest of the margin back to the trader", () => {
    const open = run(long, protect, { kind: "price", to: 92_900 }, { kind: "price", to: 99_000 });
    const balance = open.balance;
    const closed = applyDemoEvent(open, { kind: "close" });
    expect(closed.position).toBeNull();
    expect(closed.drawn).toBe(0n);
    expect(closed.log.at(-1)!.title).toMatch(/^Settled: all/);
    expect(closed.balance).toBeGreaterThan(balance);
    expect(closed.trades[0]!.outcome).toBe("closed");
  });

  it("counts rescue money that does not come back against the weekly limit for 7 days", () => {
    const crashed = run(long, protect, { kind: "weeklyLimit", usd: 60 }, { kind: "price", to: 91_000 });
    const closed = applyDemoEvent(crashed, { kind: "close" });
    expect(closed.log.some((entry) => /did not come back/.test(entry.title))).toBe(true);
    expect(weeklyInUse(closed)).toBeGreaterThan(0n);
    expect(weeklyInUse(applyDemoEvent(closed, { kind: "wait", seconds: 7 * 86_400 }))).toBe(0n);
    expect(weeklyHeadroomLeft(applyDemoEvent(closed, { kind: "wait", seconds: 7 * 86_400 }))).toBe(60n * USDC);
  });

  it("accounts for every unit of the 301 USDC of Unliq money on every path", () => {
    const paths: DemoEvent[][] = [
      [long, protect, { kind: "price", to: 92_900 }, { kind: "price", to: 96_000 }, { kind: "wait", seconds: 3_600 }, { kind: "weeklyLimit", usd: 60 }, { kind: "price", to: 92_000 }, { kind: "close" }],
      [long, protect, { kind: "weeklyLimit", usd: 60 }, { kind: "price", to: 91_000 }, { kind: "close" }],
      [short, protect, { kind: "price", to: 109_000 }, { kind: "price", to: 120_000 }],
    ];
    for (const path of paths) expect(unliqMoney(run(...path))).toBe(301n * USDC);
  });
});

describe("settings", () => {
  it("starts rescues at the early trigger below Phoenix's cancel tier", () => {
    const state = run(long, protect, { kind: "earlyTrigger", on: true });
    expect(demoTrigger(state)).toBe(641n);
    const moved = applyDemoEvent(state, { kind: "price", to: 93_700 });
    const at = scoreOf(moved.log.find((entry) => entry.title.startsWith("Rescue"))!.title);
    expect(at).toBeGreaterThanOrEqual(641);
    expect(at).toBeLessThan(800);
  });

  it("Storm Mode prepares a rescue while the position is healthy", () => {
    const state = run(long, protect);
    expect(state.armedNeed).toBe(0n);
    const storm = applyDemoEvent(state, { kind: "storm", on: true });
    expect(storm.armedNeed).toBeGreaterThan(0n);
    expect(applyDemoEvent(storm, { kind: "storm", on: false }).armedNeed).toBe(0n);
  });

  it("draws the chart and never changes the state it was given", () => {
    const start = initialDemo();
    const moved = applyDemoEvent(start, { kind: "price", to: 98_000, quiet: true });
    expect(moved.chart.length).toBe(start.chart.length + 1);
    expect(moved.chart.at(-1)!.price).toBe(98_000);
    expect(start.chart.at(-1)!.price).toBe(100_000);
    expect(moved.log).toHaveLength(0);
  });
});
