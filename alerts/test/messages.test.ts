import { describe, expect, it } from "vitest";

import { alertMessage, weeklyMessage } from "../src/messages";

const WALLET = "BP7sV1VFnbPMPyJX1tZNbXHbZkyLNFEaBWJhyMvkbxKz";

describe("messages", () => {
  it("names the level, the score and each position's distance to liquidation", () => {
    const text = alertMessage({
      wallet: WALLET,
      subaccount: 1,
      level: 2,
      score: 870n,
      positions: [{ symbol: "BTC", long: true, markUsd: 95_500, liquidationUsd: 93_110 }],
      protectedByUnliq: true,
      appUrl: "https://example.test",
    });
    expect(text.split("\n")).toEqual([
      "Danger: your Phoenix subaccount 1 on wallet BP7s…bxKz is at score 870. Phoenix liquidates at 1000.",
      "BTC long: price $95,500, liquidation $93,110 (2.5% away).",
      "Unliq protects this account and rescues it from your reserve when it reaches your rescue score.",
      "https://example.test/app",
    ]);
  });

  it("summarises a week and says when older transactions were left out", () => {
    const report = { fromSecs: 0, toSecs: 0, rescues: 1, rescued: 43_000_000n, returned: 40_000_000n, lost: 0n, fees: 200_000n, keeperTips: 150_000n, locks: 2, locked: 9_000_000n };
    const text = weeklyMessage(WALLET, report, false, "https://example.test");
    expect(text).toContain("1 rescue added 43.00 USDC to your positions.");
    expect(text).toContain("Fees and keeper tips came to 0.35 USDC.");
    expect(text).toContain("Unliq made 2 closed-period locks (9.00 USDC).");
    expect(text).toContain("the oldest were left out");
    expect(weeklyMessage(WALLET, { ...report, locks: 1 }, true, "https://example.test")).toContain("Unliq made 1 closed-period lock (9.00 USDC).");
  });
});
