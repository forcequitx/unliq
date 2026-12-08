import { describe, expect, it } from "vitest";

import {
  SECS_PER_DAY,
  STORM_ARM_LEAD_SECS,
  availableFunding,
  crossSpare,
  effectiveTrigger,
  rescueAmount,
  score,
  stormActive,
  unitDraws,
  weeklyHeadroom,
  weeklyLosses,
  withdrawQuote,
  type Ledger,
  type Unit,
} from "../src";

describe("reserve maths mirrors the program", () => {
  it("scores and sizes a rescue like the Rust unit tests", () => {
    expect(score(196_800_000n, 238_800_000n)).toBe(824n);
    expect(score(1n, 0n)).toBeNull();
    expect(rescueAmount(196_800_000n, 238_800_000n, 500n)).toBe(155_000_000n);
  });

  it("splits best and guaranteed draws as in the worked example", () => {
    const base = { pin: 0n, drawn: 0n } as Unit;
    const sol = { ...base, subaccount: 1, cap: 450n } as Unit;
    const btc = { ...base, subaccount: 2, cap: 450n } as Unit;
    expect(unitDraws(sol, [sol, btc], { best: 600n, guaranteed: 600n }, null)).toEqual({ best: 450n, guaranteed: 150n });
  });

  it("keeps both draws inside the weekly limit, the guaranteed one after other units' full caps", () => {
    const base = { pin: 0n, drawn: 0n } as Unit;
    const sol = { ...base, subaccount: 1, cap: 450n } as Unit;
    const btc = { ...base, subaccount: 2, cap: 100n } as Unit;
    expect(unitDraws(sol, [sol, btc], { best: 600n, guaranteed: 600n }, 300n)).toEqual({ best: 300n, guaranteed: 200n });
    expect(unitDraws(sol, [sol, btc], { best: 600n, guaranteed: 600n }, 50n)).toEqual({ best: 50n, guaranteed: 0n });
  });

  it("reads the weekly loss buckets exactly as the program's unit test", () => {
    const day = (n: number) => n * SECS_PER_DAY;
    const lossByDay = [0n, 0n, 0n, 0n, 0n, 0n, 0n];
    lossByDay[20_000 % 7] = 35n;
    lossByDay[20_003 % 7] = 10n;
    const ledger = { lossByDay, lossLastDay: 20_003n, weeklyLimit: 100n, drawnTotal: 20n };
    expect(weeklyLosses(ledger, day(20_003))).toBe(45n);
    expect(weeklyLosses(ledger, day(20_006) + 86_399)).toBe(45n);
    expect(weeklyLosses(ledger, day(20_007))).toBe(10n);
    expect(weeklyLosses(ledger, day(20_010))).toBe(0n);
    expect(weeklyHeadroom(ledger, day(20_003))).toBe(35n);
    expect(weeklyHeadroom({ ...ledger, weeklyLimit: 0n }, day(20_003))).toBeNull();
  });

  it("opens Storm Mode 30 minutes before the event and closes it at the end", () => {
    const ledger = { stormStartTs: 1_000_000n, stormEndTs: 1_010_000n };
    expect(stormActive({ stormStartTs: 0n, stormEndTs: 0n }, 1_000_000)).toBe(false);
    expect(stormActive(ledger, 1_000_000 - STORM_ARM_LEAD_SECS - 1)).toBe(false);
    expect(stormActive(ledger, 1_000_000 - STORM_ARM_LEAD_SECS)).toBe(true);
    expect(stormActive(ledger, 1_009_999)).toBe(true);
    expect(stormActive(ledger, 1_010_000)).toBe(false);
  });

  it("computes the early trigger like the program's unit test", () => {
    const policy = { triggerScore: 800, targetScore: 500, earlyTrigger: true };
    expect(effectiveTrigger({ ...policy, earlyTrigger: false }, 500n, 750n)).toBe(800n);
    expect(effectiveTrigger(policy, 500n, 750n)).toBe(641n);
    expect(effectiveTrigger(policy, 500n, 700n)).toBe(689n);
    expect(effectiveTrigger({ ...policy, triggerScore: 620 }, 500n, 750n)).toBe(620n);
    expect(effectiveTrigger({ ...policy, targetScore: 600 }, 500n, 750n)).toBe(700n);
    expect(effectiveTrigger(policy, 500n, 0n)).toBe(800n);
  });
});

describe("available funding follows the program's rules", () => {
  const ledger = { onVenue: 30n, crossAllowance: 100n, crossInUse: 40n } as Ledger;
  const balances = { instant: 100n, lend: 500n };

  it("counts Jupiter Lend only up to what its vault can pay out", () => {
    const funding = availableFunding({ ledger, balances, lendWithdrawable: 50n, crossSpare: 0n, crossHasPositions: false });
    expect(funding).toEqual({ best: 150n, guaranteed: 150n });
  });

  it("adds on-venue money and the unused allowance within the cross spare, and only guarantees it when cross has no positions", () => {
    const open = availableFunding({ ledger, balances, lendWithdrawable: 10_000n, crossSpare: 1_000n, crossHasPositions: false });
    expect(open).toEqual({ best: 690n, guaranteed: 690n });
    const busy = availableFunding({ ledger, balances, lendWithdrawable: 10_000n, crossSpare: 1_000n, crossHasPositions: true });
    expect(busy).toEqual({ best: 690n, guaranteed: 600n });
    const tight = availableFunding({ ledger, balances, lendWithdrawable: 10_000n, crossSpare: 20n, crossHasPositions: false });
    expect(tight.best).toBe(620n);
  });

  it("keeps the cross account at score 500 or better", () => {
    expect(crossSpare({ maintenance: 100n, effectiveCollateral: 1_000n, withdrawable: 10_000n })).toBe(800n);
    expect(crossSpare({ maintenance: 100n, effectiveCollateral: 1_000n, withdrawable: 50n })).toBe(50n);
    expect(crossSpare({ maintenance: 600n, effectiveCollateral: 1_000n, withdrawable: 500n })).toBe(0n);
  });
});

describe("withdrawQuote pays out as withdraw.rs does", () => {
  const ledger = { unusedPinsTotal: 0n, onVenue: 0n, drawnTotal: 0n, crossInUse: 0n, principal: 1_000n } as Ledger;
  const reserve = { instant: 600n, lend: 500n, lendWithdrawable: 10_000n, uncoveredFees: 0n };

  it("charges the yield fee pro rata on the gain, as in the program's unit test (1,100 value, 1,000 principal, 550 out)", () => {
    expect(withdrawQuote(ledger, reserve, 550n)).toEqual({ available: 1_100n, fromInstant: 550n, fromLend: 0n, fee: 5n, receive: 545n });
  });

  it("keeps unused pins and counts Jupiter Lend only up to what it pays out now", () => {
    expect(withdrawQuote({ ...ledger, unusedPinsTotal: 300n }, reserve, 0n).available).toBe(800n);
    expect(withdrawQuote(ledger, { ...reserve, lendWithdrawable: 100n }, 0n).available).toBe(700n);
  });

  it("takes owed fees the guard's idle USDC cannot pay out of Jupiter Lend first, as cover_fees_owed does", () => {
    const owing = { instant: 0n, lend: 1_000n, lendWithdrawable: 10_000n, uncoveredFees: 15n };
    expect(withdrawQuote({ ...ledger, principal: 985n }, owing, 0n).available).toBe(985n);
  });
});
