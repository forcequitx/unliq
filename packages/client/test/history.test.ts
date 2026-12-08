import { address, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";

import { SECS_PER_DAY, eventsCsv, ledgerHistory, weeklyReport, type LedgerEventRecord, type UnliqEvent } from "../src";
import { simulatedEvents } from "../src/sender";

const owner: Address = address("11111111111111111111111111111111");
const event = (kind: UnliqEvent["kind"], fields: Partial<UnliqEvent> = {}): UnliqEvent => ({
  kind,
  owner,
  amount: 0n,
  secondary: 0n,
  tertiary: 0n,
  tip: 0n,
  scoreBefore: 0n,
  scoreAfter: 0n,
  subaccount: 1,
  ...fields,
});
const record = (blockTime: number, item: UnliqEvent, signature = `sig${blockTime}`): LedgerEventRecord => ({ signature, blockTime, event: item });

const NOW = 2_000_000;
const DAY = SECS_PER_DAY;

describe("weeklyReport", () => {
  it("sums only the last 7 days", () => {
    const records = [
      record(NOW - 100, event("sweep", { amount: 40_000_000n, secondary: 40_000_000n, tertiary: 200_000n, tip: 20_000n })),
      record(NOW - 100, event("loss", { amount: 5_000_000n, secondary: 40_000_000n })),
      record(NOW - 300, event("rescue", { amount: 43_000_000n, tip: 127_500n })),
      record(NOW - 400, event("withdraw", { amount: 10_000_000n, tertiary: 100_000n })),
      record(NOW - 600, event("lock", { amount: 12_000_000n, tip: 20_000n })),
      record(NOW - 8 * DAY, event("rescue", { amount: 99_000_000n })),
    ];
    expect(weeklyReport(records, NOW)).toEqual({
      fromSecs: NOW - 7 * DAY,
      toSecs: NOW,
      rescues: 1,
      rescued: 43_000_000n,
      returned: 35_000_000n,
      lost: 5_000_000n,
      fees: 300_000n,
      keeperTips: 167_500n,
      locks: 1,
      locked: 12_000_000n,
    });
  });
});

describe("weeklyReport on settles", () => {
  it("counts only the rescued money that came back, so returned plus lost equals what was drawn", () => {
    const records = [
      record(NOW - 10, event("sweep", { amount: 90_000_000n, secondary: 40_000_000n, subaccount: 2 })),
      record(NOW - 20, event("sweep", { amount: 25_000_000n, secondary: 40_000_000n, subaccount: 3 })),
      record(NOW - 20, event("loss", { amount: 25_000_000n, secondary: 40_000_000n, subaccount: 3 })),
      record(NOW - 30, event("sweep", { amount: 0n, secondary: 30_000_000n, subaccount: 0 })),
    ];
    const report = weeklyReport(records, NOW);
    expect(report.returned).toBe(40_000_000n + 15_000_000n + 30_000_000n);
    expect(report.returned + report.lost).toBe(110_000_000n);
  });

  it("nets a cross-account settle's loss out of what came back", () => {
    const records = [
      record(NOW - 10, event("sweep", { amount: 0n, secondary: 40_000_000n, subaccount: 0 })),
      record(NOW - 10, event("loss", { amount: 15_000_000n, secondary: 40_000_000n, subaccount: 0 })),
    ];
    const report = weeklyReport(records, NOW);
    expect(report.returned).toBe(25_000_000n);
    expect(report.lost).toBe(15_000_000n);
    expect(report.returned + report.lost).toBe(40_000_000n);
  });
});

describe("eventsCsv", () => {
  it("writes one row per event, oldest first, in UTC with 6-decimal USDC and quoted notes", () => {
    const csv = eventsCsv([
      record(1_800_000_060, event("sweep", { amount: 40_000_000n, tertiary: 200_000n, tip: 20_000n, subaccount: 2 }), "sigB"),
      record(1_800_000_000, event("rescue", { amount: 43_000_000n, tip: 127_500n, scoreBefore: 850n, scoreAfter: 499n }), "sigA"),
    ]);
    expect(csv.split("\n")).toEqual([
      "date_utc,type,subaccount,amount_usdc,fee_usdc,keeper_tip_usdc,note,signature",
      "2027-01-15T08:00:00.000Z,rescue,1,43.000000,,0.127500,into subaccount 1; score 850 to 499,sigA",
      "2027-01-15T08:01:00.000Z,sweep,2,40.000000,0.200000,0.020000,from subaccount 2 to the cross account; save fee,sigB",
      "",
    ]);
  });

  it("describes a cross-account settle by the drawn money it settled", () => {
    const csv = eventsCsv([record(1_800_000_000, event("sweep", { amount: 0n, secondary: 30_000_000n, tertiary: 150_000n, subaccount: 0 }), "sigC")]);
    expect(csv.split("\n")[1]).toBe('2027-01-15T08:00:00.000Z,sweep,0,0.000000,0.150000,,settled in the cross account; 30.000000 of drawn money; save fee,sigC');
  });
});

describe("ledgerHistory", () => {
  const program: Address = address("8bCeh9Es8bpiyip5GJbKYuAfTMZZuZwVcJg41V5zvqzw");
  const forger: Address = address("BPFLoaderUpgradeab1e11111111111111111111111");
  /** An event as `logger` writes it inside its own invoke; `ownerByte` fills the event's owner field (0 is `owner`). */
  const unliqLog = (item: UnliqEvent, logger: Address = program, ownerByte = 0) => {
    const bytes = new Uint8Array(88);
    bytes.fill(ownerByte, 0, 32);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(32, item.amount, true);
    bytes[80] = item.subaccount;
    bytes[81] = { rescue: 4, sweep: 6 }[item.kind as "rescue" | "sweep"];
    return [`Program ${logger} invoke [1]`, `Program data: ${btoa("unliq")} ${btoa(String.fromCharCode(...bytes))}`, `Program ${logger} success`];
  };

  it("keeps only events the Unliq program logged about the owner", async () => {
    const logMessages = [...unliqLog(event("rescue", { amount: 1n })), ...unliqLog(event("rescue", { amount: 2n }), forger), ...unliqLog(event("rescue", { amount: 3n }), program, 7)];
    const rpc = {
      getSignaturesForAddress: () => ({ send: async () => [{ signature: "s0", blockTime: BigInt(NOW), err: null }] }),
      getTransaction: () => ({ send: async () => ({ meta: { logMessages } }) }),
    };
    const history = await ledgerHistory(rpc as never, owner, { programId: program, owner, maxSignatures: 10 });
    expect(history.records.map((item) => item.event.amount)).toEqual([1n]);
  });

  it("reads a simulation's events only from a log that is present and not cut off", () => {
    const logs = unliqLog(event("rescue", { amount: 1n }));
    expect(simulatedEvents(logs, program)?.map((item) => item.amount)).toEqual([1n]);
    expect(simulatedEvents([`Program ${program} invoke [1]`, `Program ${program} success`], program)).toEqual([]);
    expect(simulatedEvents([`Program ${program} invoke [1]`, "Log truncated"], program)).toBeNull();
    expect(simulatedEvents(null, program)).toBeNull();
  });

  /** A fake RPC over `count` transactions, one every 60 s, newest first, each holding one rescue event. */
  function fakeRpc(count: number) {
    const signatures = Array.from({ length: count }, (_, index) => ({ signature: `s${index}`, blockTime: BigInt(NOW - index * 60), err: index === 3 ? {} : null }));
    const calls = { pages: 0, transactions: 0 };
    const rpc = {
      getSignaturesForAddress: (_address: Address, options: { limit: number; before?: string }) => ({
        send: async () => {
          calls.pages += 1;
          const start = options.before ? signatures.findIndex((entry) => entry.signature === options.before) + 1 : 0;
          return signatures.slice(start, start + options.limit);
        },
      }),
      getTransaction: (signature: string) => ({
        send: async () => {
          calls.transactions += 1;
          return { meta: { logMessages: unliqLog(event("rescue", { amount: BigInt(signature.slice(1)) })) } };
        },
      }),
    };
    return { rpc: rpc as never, calls };
  }

  it("skips failed transactions, stops at sinceSecs and reports a complete history", async () => {
    const { rpc } = fakeRpc(10);
    const history = await ledgerHistory(rpc, owner, { programId: program, owner, sinceSecs: NOW - 5 * 60, maxSignatures: 100 });
    expect(history.complete).toBe(true);
    expect(history.records.map((item) => item.event.amount)).toEqual([0n, 1n, 2n, 4n, 5n]);
  });

  it("stops at maxSignatures and reports the history as incomplete", async () => {
    const { rpc } = fakeRpc(2_500);
    const history = await ledgerHistory(rpc, owner, { programId: program, owner, maxSignatures: 1_200 });
    expect(history.complete).toBe(false);
    expect(history.records).toHaveLength(1_200);
  });

  it("reads each transaction once when a cache is shared", async () => {
    const { rpc, calls } = fakeRpc(6);
    const cache = new Map<string, LedgerEventRecord[]>();
    await ledgerHistory(rpc, owner, { programId: program, owner, maxSignatures: 100, cache });
    await ledgerHistory(rpc, owner, { programId: program, owner, maxSignatures: 100, cache });
    expect(calls.transactions).toBe(5);
  });
});
