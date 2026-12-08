import { describe, expect, it } from "vitest";

import { MAX_WALLETS_PER_CHAT, MAX_WALLETS_PER_USER, applyCommand } from "../src/commands";
import { emptyBotState } from "../src/store";

const WALLET = "BP7sV1VFnbPMPyJX1tZNbXHbZkyLNFEaBWJhyMvkbxKz";
const OTHER = "Av5bhext4hsnzKxRYnTRg7bq2SSs9K74j6dSQSdwLDaz";
const USER = 500;

describe("applyCommand", () => {
  it("subscribes from the app's /start deep link and lists the wallet", () => {
    const state = emptyBotState();
    expect(applyCommand(state, 42, USER, `/start ${WALLET}`, 100)).toContain("I now watch wallet BP7s…bxKz.");
    expect(state.chats["42"]).toEqual({ wallets: [WALLET], levels: {}, reportedWeeks: { [WALLET]: 100 }, watchers: { [WALLET]: USER } });
    expect(applyCommand(state, 42, USER, "/list", 100)).toBe(`I watch: ${WALLET}`);
    expect(applyCommand(state, 42, USER, `/watch ${WALLET}`, 100)).toContain("already");
  });

  it("rejects text that is not an address and limits wallets per chat", () => {
    const state = emptyBotState();
    expect(applyCommand(state, 1, USER, "/watch not-a-wallet", 0)).toContain("not a Solana wallet address");
    expect(state.chats["1"]).toBeUndefined();
    state.chats["1"] = { wallets: Array.from({ length: MAX_WALLETS_PER_CHAT }, (_, index) => `w${index}`), levels: {}, reportedWeeks: {}, watchers: {} };
    expect(applyCommand(state, 1, USER, `/watch ${WALLET}`, 0)).toContain(`at most ${MAX_WALLETS_PER_CHAT}`);
  });

  it("limits the wallets one user adds across all chats, so one user cannot fill the bot", () => {
    const state = emptyBotState();
    for (let chat = 0; chat < MAX_WALLETS_PER_USER; chat += 1) {
      state.chats[String(chat)] = { wallets: [`w${chat}`], levels: {}, reportedWeeks: {}, watchers: { [`w${chat}`]: USER } };
    }
    expect(applyCommand(state, 99, USER, `/watch ${WALLET}`, 0)).toContain(`at most ${MAX_WALLETS_PER_USER} wallets across all chats`);
    expect(applyCommand(state, 99, USER + 1, `/watch ${WALLET}`, 0)).toContain("I now watch wallet");
  });

  it("unwatches a wallet with its alert levels and forgets an empty chat", () => {
    const state = emptyBotState();
    applyCommand(state, 7, USER, `/watch ${WALLET}`, 0);
    applyCommand(state, 7, USER, `/watch ${OTHER}`, 0);
    state.chats["7"]!.levels = { [`${WALLET}:1`]: 2, [`${OTHER}:0`]: 1 };
    applyCommand(state, 7, USER, `/unwatch ${WALLET}`, 0);
    expect(state.chats["7"]).toEqual({ wallets: [OTHER], levels: { [`${OTHER}:0`]: 1 }, reportedWeeks: { [OTHER]: 0 }, watchers: { [OTHER]: USER } });
    applyCommand(state, 7, USER, `/unwatch ${OTHER}`, 0);
    expect(state.chats["7"]).toBeUndefined();
  });

  it("stops everything and answers unknown text with help", () => {
    const state = emptyBotState();
    applyCommand(state, 9, USER, `/watch ${WALLET}`, 0);
    applyCommand(state, 9, USER, "/stop", 0);
    expect(state.chats["9"]).toBeUndefined();
    expect(applyCommand(state, 9, USER, "hello", 0)).toContain("/watch");
    expect(applyCommand(state, 9, USER, "/start", 0)).toContain("/watch");
  });
});
