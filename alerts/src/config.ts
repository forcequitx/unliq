import { address, type Address } from "@solana/kit";
import { requiredSetting, wholeNumberSetting } from "@unliq/client/node";

export type AlertsConfig = {
  botToken: string;
  rpcUrl: string;
  programId: Address;
  appUrl: string;
  storePath: string;
  intervalMs: number;
};

/** Least time between the bot's RPC requests: 4 a second leaves the RPC key's rate limit, which it shares with the keeper, to rescues.
A watched wallet with one position costs 4 requests per check, so `MAX_WATCHED_WALLETS` (60) keeps a check near a minute. */
export const RPC_MIN_INTERVAL_MS = 250;
/** Least time between weekly-report RPC requests, on a client of their own: a report reads up to 3,000 transactions, and on the
alerts' client that queue would delay liquidation alerts. One a second keeps the bot's total at 5 a second. */
export const REPORT_RPC_MIN_INTERVAL_MS = 1_000;

const ENV_FILE = "alerts/.env";

export function loadConfig(): AlertsConfig {
  return {
    botToken: requiredSetting("TELEGRAM_BOT_TOKEN", ENV_FILE),
    rpcUrl: requiredSetting("SOLANA_RPC_URL", ENV_FILE),
    programId: address(requiredSetting("UNLIQ_PROGRAM_ID", ENV_FILE)),
    appUrl: requiredSetting("APP_URL", ENV_FILE).replace(/\/+$/, ""),
    storePath: process.env.ALERTS_STORE_PATH || "alerts-store.json",
    /** One minute when unset; under 10 seconds is refused so a typo cannot flood the RPC. */
    intervalMs: wholeNumberSetting("ALERTS_INTERVAL_MS", 60_000, 10_000, ENV_FILE),
  };
}
