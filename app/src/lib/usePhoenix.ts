"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";

import {
  fetchHistory,
  fetchMarketSession,
  fetchOrders,
  fetchTraderState,
  HISTORY_PAGE_ROWS,
  mergeOrders,
  watchTraderState,
  type HistoryKind,
  type HistoryPage,
  type HistoryRow,
  type ListedHistoryKind,
  type OrderPage,
} from "./phoenixApi";

/** Fallback refresh while Phoenix's live feed is down; while it is up, every change it pushes triggers a refresh instead. */
const FALLBACK_REFRESH_MS = 30_000;
/** Refresh while the feed is up: a socket that died without closing pushes nothing, so the figures are never older than this. */
const LIVE_REFRESH_MS = 120_000;
/** Shortest gap between re-reads of Phoenix's state triggered by pushed changes. */
const PHOENIX_REFRESH_GAP_MS = 2_000;
/** Shortest gap between `onChange` runs triggered by pushed changes; each one reads the paid RPC. */
const ON_CHANGE_GAP_MS = 10_000;

/** Runs `run` at most once per `gap` ms: at once when the last run is old enough, otherwise once more at the end of the gap. The
first gap counts from creation, when the data was just loaded. */
function throttle(run: () => void, gap: number): { call: () => void; cancel: () => void } {
  let last = Date.now();
  let timer: number | undefined;
  const fire = () => {
    timer = undefined;
    last = Date.now();
    run();
  };
  return {
    call: () => {
      if (timer !== undefined) return;
      const wait = last + gap - Date.now();
      if (wait <= 0) fire();
      else timer = window.setTimeout(fire, wait);
    },
    cancel: () => window.clearTimeout(timer),
  };
}

/** The cache key of a wallet's Phoenix accounts, also used to refresh them after the owner's own transaction. */
export function phoenixStateKey(owner: string): [string, string] {
  return ["phoenix-state", owner];
}

/** A wallet's Phoenix accounts, kept live by Phoenix's trader-state feed; `onChange` runs after pushed changes, at most every 10 s. */
export function usePhoenixAccounts(owner: string | null, onChange?: () => void) {
  const [live, setLive] = useState(false);
  const swr = useSWR(owner ? phoenixStateKey(owner) : null, ([, wallet]: [string, string]) => fetchTraderState(wallet), {
    refreshInterval: live ? LIVE_REFRESH_MS : FALLBACK_REFRESH_MS,
    revalidateOnFocus: false,
  });
  const { mutate } = swr;
  const latestOnChange = useRef(onChange);
  useEffect(() => {
    latestOnChange.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!owner) return;
    const reread = throttle(() => void mutate(), PHOENIX_REFRESH_GAP_MS);
    const notify = throttle(() => latestOnChange.current?.(), ON_CHANGE_GAP_MS);
    /** A change pushed while the tab is hidden is only noted, so a background tab spends no RPC reads; it refreshes once on return. */
    let missed = false;
    const refresh = () => {
      reread.call();
      notify.call();
    };
    const onChange = () => {
      if (document.visibilityState === "hidden") missed = true;
      else refresh();
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !missed) return;
      missed = false;
      refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    const stop = watchTraderState(owner, onChange, setLive);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      reread.cancel();
      notify.cancel();
      stop();
      setLive(false);
    };
  }, [owner, mutate]);

  return { ...swr, live };
}

/** Loaded Phoenix history of one kind: `loaded` is false until the first page arrives, and `loadMore` reads the next page. */
type PhoenixHistory = { rows: HistoryRow[]; loaded: boolean; more: boolean; validating: boolean; error: Error | undefined; loadMore: () => void; retry: () => void };

const PAGES_OPTIONS = { revalidateFirstPage: false, revalidateOnFocus: false };

/** Cursor-paged reads of one Phoenix list, `rows` per request; a null `name` reads nothing. */
function usePages<Page extends { nextCursor: string | null }>(
  name: string | null,
  owner: string | null,
  symbol: string | null,
  rows: number,
  read: (wallet: string, cursor: string | null, symbolFilter: string | null, pageRows: number) => Promise<Page>,
) {
  return useSWRInfinite<Page>(
    (index, previous: Page | null) => (name && owner && (index === 0 || previous?.nextCursor) ? ["phoenix-history", name, owner, symbol, rows, index === 0 ? null : previous!.nextCursor] : null),
    ([, , wallet, symbolFilter, pageRows, cursor]: [string, string, string, string | null, number, string | null]) => read(wallet, cursor, symbolFilter, pageRows),
    PAGES_OPTIONS,
  );
}

/** One kind of Phoenix history, newest first, `rows` per request and loaded on demand with Phoenix's cursors; orders merge
Phoenix's two order lists. */
export function usePhoenixHistory(kind: HistoryKind, owner: string | null, symbol: string | null, rows = HISTORY_PAGE_ROWS): PhoenixHistory {
  const orders = kind === "orders";
  const listed = usePages<HistoryPage>(orders ? null : kind, owner, symbol, rows, (wallet, cursor, symbolFilter, pageRows) => fetchHistory(kind as ListedHistoryKind, wallet, cursor, symbolFilter, pageRows));
  const every = usePages<OrderPage>(orders ? "orders-every" : null, owner, symbol, rows, (wallet, cursor, symbolFilter, pageRows) => fetchOrders("every", wallet, cursor, symbolFilter, pageRows));
  const resting = usePages<OrderPage>(orders ? "orders-resting" : null, owner, symbol, rows, (wallet, cursor, symbolFilter, pageRows) => fetchOrders("resting", wallet, cursor, symbolFilter, pageRows));

  if (!orders) {
    const pages = listed.data ?? [];
    return {
      rows: pages.flatMap((page) => page.rows),
      loaded: listed.data !== undefined,
      more: pages.length > 0 && pages[pages.length - 1]!.nextCursor !== null,
      validating: listed.isValidating,
      error: listed.error as Error | undefined,
      loadMore: () => void listed.setSize(listed.size + 1),
      retry: () => void listed.mutate(),
    };
  }
  const merged = every.data && resting.data ? mergeOrders(every.data, resting.data) : null;
  const sources = { every, resting };
  return {
    rows: merged?.rows ?? [],
    loaded: merged !== null,
    more: merged?.more ?? false,
    validating: every.isValidating || resting.isValidating,
    error: (every.error ?? resting.error) as Error | undefined,
    loadMore: () => merged?.behind.forEach((source) => void sources[source].setSize(sources[source].size + 1)),
    retry: () => {
      void every.mutate();
      void resting.mutate();
    },
  };
}

/** Calendar sessions for the markets a wallet holds; crypto markets have none and are left out. */
export function useMarketSessions(symbols: readonly string[]) {
  const key = [...new Set(symbols)].sort().join(",");
  return useSWR(key ? ["phoenix-sessions", key] : null, async ([, joined]: [string, string]) => (await Promise.all(joined.split(",").map(fetchMarketSession))).flatMap((session) => session ?? []), {
    refreshInterval: 10 * 60_000,
    revalidateOnFocus: false,
  });
}
