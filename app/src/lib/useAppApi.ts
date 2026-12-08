"use client";

import type { UnliqMarkets, PhoenixMarketInfo } from "@unliq/client";
import useSWR, { type SWRConfiguration } from "swr";

import { parseJson } from "./bigintJson";
import type { AppState, ReportResponse } from "./types";

/** Longest wait for one answer: past the server's longest read deadline (60 s, for history), so the server's own message comes first. */
const FETCH_TIMEOUT_MS = 70_000;

async function fetchText(url: string): Promise<string> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    text = await response.text();
  } catch (error) {
    if ((error as { name?: string } | null)?.name === "TimeoutError") throw new Error("The server did not answer in time. Try again in a moment.");
    throw error;
  }
  if (!response.ok) {
    let message = `The server could not answer (HTTP ${response.status}). Try again in a moment.`;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? message;
    } catch {
      /** The body was not JSON; keep the status message. */
    }
    throw new Error(message);
  }
  return text;
}

const RETRY_FIRST_MS = 15_000;
const RETRY_MAX_MS = 60_000;
/** The one pending retry per cache key; other failed reads of that key (focus, "Try again", live-feed refreshes) start none. */
const pendingRetries = new Set<string>();

/** A failed read is retried after about 15 s, then 30 s, then about 60 s apart until one succeeds; each wait is spread by ±50%,
after the cap, so tabs do not retry together. SWR skips its regular refresh while the last read failed, so it must keep retrying. */
const CHAIN_READ_RETRY: Pick<SWRConfiguration, "onErrorRetry"> = {
  onErrorRetry: (_error, key, _config, revalidate, options) => {
    if (pendingRetries.has(key)) return;
    pendingRetries.add(key);
    const delay = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** ((options.retryCount ?? 1) - 1)) * (0.5 + Math.random());
    setTimeout(() => {
      pendingRetries.delete(key);
      void revalidate(options);
    }, delay);
  },
};

/** One wallet's state from the server; `fresh` asks for a read that starts now rather than a shared recent one; the server
starts a wallet's fresh reads a few seconds apart. */
export async function fetchAppState(owner: string, fresh = false): Promise<AppState> {
  return parseJson<AppState>(await fetchText(`/api/state?owner=${owner}${fresh ? "&fresh=1" : ""}`));
}

/** The cache key of one wallet's state, also used to refresh it after the owner's own transaction. */
export function appStateKey(owner: string): [string, string] {
  return ["state", owner];
}

/** Live state for one wallet, refreshed every 30 seconds and whenever Phoenix's live feed reports a change (see `usePhoenixAccounts`);
the previous wallet's data is not kept while another loads. */
export function useAppState(owner: string | null) {
  return useSWR<AppState>(owner ? appStateKey(owner) : null, ([, wallet]: [string, string]) => fetchAppState(wallet), {
    refreshInterval: 30_000,
    ...CHAIN_READ_RETRY,
  });
}

/** The cache key of one wallet's weekly report, also used to refresh it after the owner's own transaction. */
export function weeklyReportKey(owner: string) {
  return `/api/report?owner=${owner}`;
}

/** The ledger's last 7 days, summed; refreshed every minute because it reads many transactions. */
export function useWeeklyReport(owner: string | null) {
  return useSWR<ReportResponse>(owner ? weeklyReportKey(owner) : null, async (url: string) => parseJson<ReportResponse>(await fetchText(url)), {
    refreshInterval: 60_000,
    revalidateOnFocus: false,
    ...CHAIN_READ_RETRY,
  });
}

/** Phoenix's market setup, which transactions are built from; re-read every 10 minutes, as often as the server reloads it, so an
open tab builds with Phoenix's current arena accounts. */
export function useMarkets() {
  return useSWR<{ markets: UnliqMarkets; perps: PhoenixMarketInfo[] }>("/api/markets", async (url: string) => JSON.parse(await fetchText(url)), {
    refreshInterval: 10 * 60_000,
    revalidateOnFocus: false,
    ...CHAIN_READ_RETRY,
  });
}
