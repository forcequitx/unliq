/** Chat commands: /start (with the app's wallet deep link), /watch, /unwatch, /list, /stop, /help. */

import { isAddress } from "@solana/kit";
import { SCORE_SCALE } from "@unliq/client";

import { ALERT_LEVELS } from "./levels";
import { HELP_MESSAGE, shortWallet } from "./messages";
import type { BotState } from "./store";

export const MAX_WALLETS_PER_CHAT = 5;
/** Most wallets one Telegram user may add across all chats, so one user cannot fill the bot for everyone else. */
export const MAX_WALLETS_PER_USER = 10;
/** Most distinct wallets all chats together may watch: a wallet with one position costs 4 paced requests (1 s) per check, and 2
more per extra position, so 60 keep one check of every wallet near the default one-minute interval. */
const MAX_WATCHED_WALLETS = 60;

/** Applies one message from Telegram user `userId` to the bot state and returns the reply. `week` is the current `weekNumber`, so a
newly watched wallet's first weekly report comes the week after. */
export function applyCommand(state: BotState, chatId: number, userId: number, text: string, week: number): string {
  const [command = "", argument = ""] = text.trim().split(/\s+/);
  const name = command.toLowerCase().replace(/@.*$/, "");
  const key = String(chatId);
  const chat = state.chats[key];

  switch (name) {
    case "/start":
    case "/watch": {
      if (!argument) return HELP_MESSAGE;
      if (!isAddress(argument)) return "That is not a Solana wallet address. Send /watch followed by the address.";
      const subscription = chat ?? { wallets: [], levels: {}, reportedWeeks: {}, watchers: {} };
      if (subscription.wallets.includes(argument)) return `I already watch wallet ${shortWallet(argument)}.`;
      if (subscription.wallets.length >= MAX_WALLETS_PER_CHAT) return `I watch at most ${MAX_WALLETS_PER_CHAT} wallets per chat. Send /unwatch with one of them first.`;
      const added = Object.values(state.chats).reduce((count, other) => count + Object.values(other.watchers).filter((watcher) => watcher === userId).length, 0);
      if (added >= MAX_WALLETS_PER_USER) return `You can add at most ${MAX_WALLETS_PER_USER} wallets across all chats. Send /unwatch with one of them first.`;
      const watched = new Set(Object.values(state.chats).flatMap((other) => other.wallets));
      if (!watched.has(argument) && watched.size >= MAX_WATCHED_WALLETS) return "I am watching as many wallets as I can right now. Try again later.";
      subscription.wallets.push(argument);
      subscription.reportedWeeks[argument] = week;
      subscription.watchers[argument] = userId;
      state.chats[key] = subscription;
      return `I now watch wallet ${shortWallet(argument)}. I message you when a Phoenix position reaches score ${ALERT_LEVELS.map((level) => level.score).join(", ")} (Phoenix liquidates at ${SCORE_SCALE}), and send a weekly report if it has an Unliq reserve.`;
    }
    case "/unwatch": {
      if (!chat || !chat.wallets.includes(argument)) return "I do not watch that wallet in this chat. Send /list to see the ones I watch.";
      chat.wallets = chat.wallets.filter((wallet) => wallet !== argument);
      chat.levels = Object.fromEntries(Object.entries(chat.levels).filter(([levelKey]) => !levelKey.startsWith(`${argument}:`)));
      delete chat.reportedWeeks[argument];
      delete chat.watchers[argument];
      if (chat.wallets.length === 0) delete state.chats[key];
      return `I stopped watching wallet ${shortWallet(argument)}.`;
    }
    case "/list":
      return chat && chat.wallets.length > 0 ? `I watch: ${chat.wallets.join(", ")}` : "I do not watch any wallet in this chat yet. Send /watch followed by a wallet address.";
    case "/stop":
      delete state.chats[key];
      return "I stopped watching every wallet in this chat. Send /watch with an address to start again.";
    default:
      return HELP_MESSAGE;
  }
}
