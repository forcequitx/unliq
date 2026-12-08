import {
  HISTORY_MAX_SIGNATURES,
  MARKETS_RELOAD_MS,
  MARKETS_RETRY_MS,
  UNIT_ACCOUNTS,
  createUnliqRpc,
  decodeUnit,
  ledgerAddress,
  ledgerHistory,
  livePerpAssets,
  loadPhoenixVenue,
  marketLookups,
  phoenixTraderAddress,
  programAccounts,
  readSubaccountRisk,
  SECS_PER_DAY,
  ticksToUsd,
  tradedSubaccounts,
  weeklyReport,
  type LedgerEventRecord,
  type PhoenixVenue,
  type UnliqRpc,
} from "@unliq/client";
import { address, type Address } from "@solana/kit";
import { logLine as log, retryStartup } from "@unliq/client/node";

import { applyCommand } from "./commands";
import { REPORT_RPC_MIN_INTERVAL_MS, RPC_MIN_INTERVAL_MS, loadConfig, type AlertsConfig } from "./config";
import { nextLevel } from "./levels";
import { alertMessage, weeklyMessage, type PositionLine } from "./messages";
import { Store, weekNumber, type ChatState } from "./store";
import { TelegramError, telegramBot, type TelegramBot } from "./telegram";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nowSecs = () => Math.floor(Date.now() / 1000);

/** `rpc` serves the position checks; `reportRpc` is a slower client of its own for weekly reports, so they never delay an alert. */
type Context = {
  config: AlertsConfig;
  bot: TelegramBot;
  store: Store;
  rpc: UnliqRpc;
  reportRpc: UnliqRpc;
  phoenix: PhoenixVenue["phoenix"];
  perpAssetMap: Address;
  perps: { symbol: string; assetId: number }[];
};

/** Sends to one chat. A chat that blocked the bot is forgotten; a group that became a supergroup moves to its new id and is sent
to there. Returns the id of the chat the message reached, or null. */
async function deliver(context: Context, chatId: string, text: string): Promise<string | null> {
  const { state } = context.store;
  try {
    await context.bot.send(Number(chatId), text);
    return chatId;
  } catch (error) {
    if (error instanceof TelegramError && error.migratedTo !== null) {
      const movedId = String(error.migratedTo);
      if (state.chats[chatId] && !state.chats[movedId]) state.chats[movedId] = state.chats[chatId];
      delete state.chats[chatId];
      await context.store.save();
      log("A group chat became a supergroup, so its subscriptions moved to the new chat id");
      return state.chats[movedId] ? deliver(context, movedId, text) : null;
    }
    if (error instanceof TelegramError && error.chatGone) {
      delete state.chats[chatId];
      await context.store.save();
      log("A chat blocked the bot, so its subscriptions were removed");
    } else {
      log(`Could not send a message to a chat: ${(error as Error).message}`);
    }
    return null;
  }
}

/** Answers chat commands forever; the update offset is saved so a restart never replays a message. */
async function answerCommands(context: Context) {
  for (;;) {
    try {
      for (const update of await context.bot.updates(context.store.state.updateOffset)) {
        context.store.state.updateOffset = update.update_id + 1;
        const message = update.message;
        /** A group's ordinary messages (its id is negative) get no reply; only commands do, so the bot never answers a conversation. */
        const addressed = message?.text !== undefined && (message.chat.id > 0 || message.text.trimStart().startsWith("/"));
        /** In a private chat the sender is the chat; Telegram names the sender in groups. */
        const reply = message?.text && addressed ? applyCommand(context.store.state, message.chat.id, message.from?.id ?? message.chat.id, message.text, weekNumber(nowSecs())) : null;
        /** A failed save is logged and the reply still goes out: the command already took effect in memory and the next save keeps it. */
        await context.store.save().catch((error: unknown) => log(`Could not save the bot's state: ${(error as Error).message}`));
        if (message && reply !== null) await deliver(context, String(message.chat.id), reply);
      }
    } catch (error) {
      log(`Could not handle new Telegram messages; retrying in 5 seconds: ${(error as Error).message}`);
      await sleep(5_000);
    }
  }
}

/** Whether `chat` still exists and still watches `wallet`; a /stop, /unwatch or blocked bot during an await ends either. */
const stillWatched = (context: Context, chatId: string, chat: ChatState, wallet: string) => context.store.state.chats[chatId] === chat && chat.wallets.includes(wallet);

/** Every subaccount Unliq protects, as "owner:subaccount". */
async function protectedSubaccounts(context: Context): Promise<Set<string>> {
  const accounts = await programAccounts(context.rpc, context.config.programId, UNIT_ACCOUNTS);
  return new Set(accounts.map((account) => decodeUnit(account.data)).map((unit) => `${unit.owner}:${unit.subaccount}`));
}

/** Checks every watched wallet once and sends an alert to each subscribed chat whose level for a subaccount rose. */
async function watchPositions(context: Context) {
  const wallets = context.store.wallets();
  if (wallets.length === 0) return;
  const live = await livePerpAssets(context.rpc, context.perpAssetMap);
  const lookup = marketLookups(context.perps, live);
  /** Read at most once per check, and only when an alert needs it: most checks send none. */
  let protectedKeys: Promise<Set<string>> | null = null;

  for (const wallet of wallets) {
    try {
      const owner = address(wallet);
      const seen = new Set<string>();
      for (const subaccount of await tradedSubaccounts(context.phoenix, owner, [])) {
        const risk = await readSubaccountRisk(context.phoenix, context.rpc, await phoenixTraderAddress(owner, subaccount), lookup);
        if (!risk.exists || risk.positions.length === 0) continue;
        const key = `${wallet}:${subaccount}`;
        seen.add(key);
        const positions: PositionLine[] = risk.positions.map((position) => {
          const asset = live.get(position.assetId);
          return {
            symbol: position.symbol,
            long: position.baseLots > 0n,
            markUsd: asset ? ticksToUsd(position.markPriceTicks, asset) : null,
            liquidationUsd: asset && position.liquidationPriceTicks !== null ? ticksToUsd(position.liquidationPriceTicks, asset) : null,
          };
        });
        for (const [chatId, chat] of Object.entries(context.store.state.chats)) {
          if (!stillWatched(context, chatId, chat, wallet)) continue;
          const previous = chat.levels[key] ?? 0;
          const level = nextLevel(previous, risk.score);
          if (level === previous) continue;
          if (level < previous) {
            chat.levels[key] = level;
            continue;
          }
          /** A raised level is recorded and saved only once its alert is delivered, so a crash neither loses nor repeats an alert. */
          protectedKeys ??= protectedSubaccounts(context);
          const text = alertMessage({ wallet, subaccount, level, score: risk.score, positions, protectedByUnliq: (await protectedKeys).has(key), appUrl: context.config.appUrl });
          const reached = await deliver(context, chatId, text);
          if (reached !== null && stillWatched(context, reached, chat, wallet)) {
            chat.levels[key] = level;
            await context.store.save();
          }
        }
      }
      for (const chat of Object.values(context.store.state.chats)) {
        for (const key of Object.keys(chat.levels)) {
          if (key.startsWith(`${wallet}:`) && !seen.has(key)) delete chat.levels[key];
        }
      }
    } catch (error) {
      log(`Could not check wallet ${wallet}; it is checked again next cycle: ${(error as Error).message}`);
    }
  }
  await context.store.save();
}

/** Decoded events of the transactions read for reports still to deliver, so a report whose delivery failed is not read again; it
is emptied once a pass leaves no report waiting. */
const reportEvents = new Map<string, LedgerEventRecord[]>();

/** Once each UTC week, sends every chat a report for each watched wallet that has an Unliq reserve. A report that fails is retried
on the next pass; one that was sent is saved at once, so a restart never sends it twice. */
async function sendWeeklyReports(context: Context) {
  const week = weekNumber(nowSecs());
  let waiting = false;
  for (const [chatId, chat] of Object.entries(context.store.state.chats)) {
    for (const wallet of chat.wallets) {
      if (!stillWatched(context, chatId, chat, wallet) || (chat.reportedWeeks[wallet] ?? week) >= week) continue;
      try {
        const owner = address(wallet);
        const ledger = await ledgerAddress(context.config.programId, owner);
        const { value } = await context.reportRpc.getAccountInfo(ledger, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send();
        if (value) {
          /** Each report covers the 7 days before its own read, since one pass can take many minutes. */
          const reportNow = nowSecs();
          const history = await ledgerHistory(context.reportRpc, ledger, { programId: context.config.programId, owner, sinceSecs: reportNow - 7 * SECS_PER_DAY, maxSignatures: HISTORY_MAX_SIGNATURES, cache: reportEvents });
          /** A report read can take minutes; a chat that stopped watching meanwhile gets no report. */
          if (!stillWatched(context, chatId, chat, wallet)) continue;
          const reached = await deliver(context, chatId, weeklyMessage(wallet, weeklyReport(history.records, reportNow), history.complete, context.config.appUrl));
          if (reached === null) waiting = true;
          if (reached === null || !stillWatched(context, reached, chat, wallet)) continue;
        } else if (!stillWatched(context, chatId, chat, wallet)) {
          continue;
        }
        chat.reportedWeeks[wallet] = week;
      } catch (error) {
        waiting = true;
        log(`Could not send the weekly report for wallet ${wallet}; it is retried next cycle: ${(error as Error).message}`);
        continue;
      }
      /** Saved at once, so a restart never sends this report twice; a failed save is only logged, since the report was sent. */
      await context.store.save().catch((error: unknown) => log(`Could not save that the weekly report for wallet ${wallet} was sent: ${(error as Error).message}`));
    }
  }
  if (!waiting) reportEvents.clear();
}

/** Sends weekly reports forever on their own loop, beside the position checks, so a long report never holds up an alert. */
async function reportWeekly(context: Context) {
  for (;;) {
    try {
      await sendWeeklyReports(context);
    } catch (error) {
      log(`Weekly reports failed and will run again: ${(error as Error).message}`);
    }
    await sleep(context.config.intervalMs);
  }
}

/** The parts of Phoenix's market setup the position checks use. */
const venueFields = ({ phoenix, markets, perps }: PhoenixVenue) => ({
  phoenix,
  perpAssetMap: markets.phoenix.perpAssetMap,
  perps: perps.map((perp) => ({ symbol: perp.symbol, assetId: perp.assetId })),
});

async function main() {
  const config = loadConfig();
  const store = await Store.open(config.storePath);
  const context: Context = {
    config,
    bot: telegramBot(config.botToken),
    store,
    rpc: createUnliqRpc(config.rpcUrl, { minIntervalMs: RPC_MIN_INTERVAL_MS }),
    reportRpc: createUnliqRpc(config.rpcUrl, { minIntervalMs: REPORT_RPC_MIN_INTERVAL_MS }),
    ...venueFields(await retryStartup("load Phoenix's market setup", () => loadPhoenixVenue(config.rpcUrl, config.programId))),
  };
  let loadedAt = Date.now();
  log(`Alert bot started: watching ${store.wallets().length} wallets for ${Object.keys(store.state.chats).length} chats`);
  void answerCommands(context);
  void reportWeekly(context);
  for (;;) {
    /** A reader's setup never refreshes itself, so a new one is loaded when due; a failed load is tried again after `MARKETS_RETRY_MS`. */
    if (Date.now() - loadedAt >= MARKETS_RELOAD_MS) {
      try {
        Object.assign(context, venueFields(await loadPhoenixVenue(config.rpcUrl, config.programId)));
        loadedAt = Date.now();
      } catch (error) {
        loadedAt = Date.now() - MARKETS_RELOAD_MS + MARKETS_RETRY_MS;
        log(`Reloading Phoenix's market setup failed; the last copy stays in use: ${(error as Error).message}`);
      }
    }
    try {
      await watchPositions(context);
    } catch (error) {
      log(`Check cycle failed and will run again: ${(error as Error).message}`);
    }
    await sleep(config.intervalMs);
  }
}

main().catch((error) => {
  log(`Alert bot stopped: ${(error as Error).message}`);
  process.exit(1);
});
