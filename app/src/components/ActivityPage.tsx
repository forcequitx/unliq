"use client";

import { useRef, useState, type KeyboardEvent } from "react";

import { saveFile, toCsv } from "@/lib/csv";
import { MISSING_VALUE, accountName, formatUsd } from "@/lib/format";
import { HISTORY_COLUMNS, type HistoryKind, type HistoryRow } from "@/lib/phoenixApi";
import type { AppState } from "@/lib/types";
import { usePhoenixHistory } from "@/lib/usePhoenix";

import { ActivityLog } from "./ActivityLog";
import { ButtonLabel, RetryButton } from "./ButtonParts";
import { EmptyState } from "./EmptyState";
import { Icon, type IconName } from "./Icon";
import { LedgerSkeleton, LedgerTable, type LedgerRow } from "./LedgerTable";
import { Notice } from "./Notice";
import { SelectMenu, type SelectOption } from "./SelectMenu";

type Tab = "unliq" | HistoryKind;
type SortKey = "newest" | "oldest" | "amount";

/** Each kind of activity with its icon; a Phoenix row shows its kind's icon too. */
const TABS: { tab: Tab; label: string; icon: IconName }[] = [
  { tab: "unliq", label: "Unliq", icon: "shield" },
  { tab: "trades", label: "Trades", icon: "swap" },
  { tab: "orders", label: "Orders", icon: "receipt" },
  { tab: "liquidations", label: "Liquidations", icon: "fire" },
  { tab: "transfers", label: "Transfers", icon: "transfer" },
  { tab: "funding", label: "Funding", icon: "percent" },
];
const KIND_ICON = Object.fromEntries(TABS.map((item) => [item.tab, item.icon])) as Record<Tab, IconName>;

const EMPTY: Record<HistoryKind, { title: string; body: string }> = {
  trades: { title: "No Phoenix trades yet", body: "Trades you make on Phoenix or in Solflare appear here." },
  orders: { title: "No Phoenix orders yet", body: "Orders you place on Phoenix appear here, open or closed." },
  liquidations: { title: "No liquidations", body: "Phoenix has not liquidated any position in this wallet." },
  transfers: { title: "No transfers yet", body: "Deposits, withdrawals and moves between your Phoenix accounts appear here." },
  funding: { title: "No funding payments yet", body: "Funding paid or received on your positions appears here." },
};

/** Rows drawn at first and added by each "Load more"; Phoenix pages hold up to 1,000, and drawing them all at once is slow. */
const ROWS_PER_STEP = 100;
/** Placeholder rows while a tab's first page loads; enough to fill the panel. */
const HISTORY_SKELETON_ROWS = 9;

const SORTS: SelectOption<SortKey>[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "amount", label: "Largest amount" },
];

/** Everything that happened in this wallet: Unliq's own actions and its Phoenix history by kind. */
export function ActivityPage({ state, symbols }: { state: AppState; symbols: readonly string[] }) {
  const [tab, setTab] = useState<Tab>("unliq");
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  /** Arrow keys, Home and End move between the tabs, which are one Tab stop. */
  function onTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = TABS.findIndex((item) => item.tab === tab);
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const id = TABS[(next + TABS.length) % TABS.length]!.tab;
    setTab(id);
    tabRefs.current[id]?.focus();
  }

  return (
    <section className="dash-section" aria-labelledby="activity-page-title">
      <h2 id="activity-page-title" className="visually-hidden">
        Activity
      </h2>
      <div className="tab-bar" role="tablist" aria-label="Kind of activity">
        {TABS.map((item) => (
          <button
            key={item.tab}
            ref={(element) => {
              tabRefs.current[item.tab] = element;
            }}
            type="button"
            role="tab"
            id={`activity-tab-${item.tab}`}
            aria-selected={tab === item.tab}
            aria-controls="activity-panel"
            tabIndex={tab === item.tab ? 0 : -1}
            onClick={() => setTab(item.tab)}
            onKeyDown={onTabKey}
          >
            <Icon name={item.icon} size={16} weight={tab === item.tab ? "fill" : "regular"} />
            {item.label}
          </button>
        ))}
      </div>
      <div id="activity-panel" className="activity-panel" role="tabpanel" aria-labelledby={`activity-tab-${tab}`}>
        {tab === "unliq" ? <ActivityLog state={state} /> : <PhoenixHistory key={tab} kind={tab} owner={state.owner} symbols={symbols} />}
      </div>
    </section>
  );
}

const amountText = (row: HistoryRow) => {
  if (row.amount === null) return null;
  const sign = row.amount >= 0 ? "+" : "−";
  return row.amountUnit === "usdc" ? `${sign}${Math.abs(row.amount).toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC` : `${sign}${formatUsd(Math.abs(row.amount))}`;
};

/** Trades and orders are buys and sells (a sell can close a long); liquidations and funding belong to a long or short position. */
const sideLabel = (kind: HistoryKind, side: "long" | "short") => (kind === "trades" || kind === "orders" ? (side === "long" ? "Buy" : "Sell") : side === "long" ? "Long" : "Short");

/** One Phoenix history row as a ledger row: the account (when Phoenix reports it), the kind's figures, then the amount or status. */
function ledgerRow(kind: HistoryKind, row: HistoryRow): LedgerRow {
  const amount = amountText(row);
  return {
    id: row.id,
    time: row.time,
    icon: row.tone === "bad" ? "fire" : KIND_ICON[kind],
    tone: row.tone === "bad" ? "bad" : "info",
    title: row.title,
    side: row.side ? { side: row.side, label: sideLabel(kind, row.side) } : null,
    cells: [row.account === null ? MISSING_VALUE : accountName(row.account), ...row.facts],
    last: row.status ? (
      <span className="ledger-status" data-status={row.status.toLowerCase()}>
        {row.status}
      </span>
    ) : amount ? (
      <span className={row.amount! >= 0 ? "gain" : "loss"}>{amount}</span>
    ) : (
      MISSING_VALUE
    ),
    signature: row.signature,
  };
}

/** One kind of Phoenix history with a token filter applied by Phoenix, a side filter and a sort over the loaded rows. */
function PhoenixHistory({ kind, owner, symbols }: { kind: HistoryKind; owner: string; symbols: readonly string[] }) {
  const [token, setToken] = useState("all");
  const [side, setSide] = useState<"all" | "long" | "short">("all");
  const [sort, setSort] = useState<SortKey>("newest");
  const byToken = kind !== "transfers";
  const history = usePhoenixHistory(kind, owner, byToken && token !== "all" ? token : null);
  const [drawn, setDrawn] = useState(ROWS_PER_STEP);
  const rows = history.rows
    .filter((row) => side === "all" || row.side === side)
    .sort((a, b) => (sort === "oldest" ? a.time - b.time : sort === "amount" ? Math.abs(b.amount ?? 0) - Math.abs(a.amount ?? 0) : b.time - a.time));
  const waiting = rows.length <= drawn && history.validating;
  const columns = ["Account", ...HISTORY_COLUMNS[kind].facts];

  /** Draws the next rows already loaded, and reads Phoenix's next page once fewer than a step's worth are left to draw. */
  function showMore() {
    const next = drawn + ROWS_PER_STEP;
    if (history.more && rows.length - next < ROWS_PER_STEP) history.loadMore();
    setDrawn(next);
  }

  function download() {
    const header = ["Time (UTC)", "Kind", "Token", "Account", "Side", "What", "Details", "Amount", "Unit", "Transaction"];
    const body = rows.map((row) => [new Date(row.time).toISOString(), row.kind, row.symbol, row.account === null ? null : accountName(row.account), row.side, row.title, row.detail, row.amount, row.amount === null ? null : row.amountUnit.toUpperCase(), row.signature]);
    saveFile(`phoenix-${kind}-${owner.slice(0, 6)}.csv`, new Blob([toCsv([header, ...body])], { type: "text/csv;charset=utf-8" }));
  }

  const filtered = token !== "all" || side !== "all";
  const trading = kind === "trades" || kind === "orders";
  const sides: SelectOption<typeof side>[] = [
    { value: "all", label: trading ? "Buys and sells" : "Long and short" },
    { value: "long", label: trading ? "Buys" : "Long" },
    { value: "short", label: trading ? "Sells" : "Short" },
  ];

  return (
    <>
      <div className="filter-bar" role="group" aria-label="Filter and sort">
        {byToken && <SelectMenu label="Token" value={token} options={[{ value: "all", label: "All tokens" }, ...symbols.map((symbol) => ({ value: symbol, label: symbol }))]} onChange={setToken} />}
        {kind !== "transfers" && <SelectMenu label="Side" value={side} options={sides} onChange={setSide} />}
        <SelectMenu label="Sort" value={sort} options={SORTS} onChange={setSort} />
        <button type="button" className="btn btn-small" onClick={download} disabled={rows.length === 0}>
          <Icon name="download" size={16} />
          <ButtonLabel>Download CSV</ButtonLabel>
        </button>
      </div>

      <div className="panel history">
        <div className="history-body scroll-area">
          {history.error && !history.loaded ? (
            <EmptyState icon="warning" className="history-empty" title="Phoenix history couldn't load" action={<RetryButton onRetry={history.retry} />}>
              Phoenix didn&apos;t answer just now. Your history appears here once it does.
            </EmptyState>
          ) : !history.loaded ? (
            <LedgerSkeleton columns={columns} last={HISTORY_COLUMNS[kind].last} linked={HISTORY_COLUMNS[kind].linked} rows={HISTORY_SKELETON_ROWS} label={`Loading Phoenix ${kind}`} />
          ) : rows.length === 0 ? (
            <EmptyState icon="history" className="history-empty" title={filtered ? "Nothing matches these filters" : EMPTY[kind].title}>
              {filtered ? "No row loaded so far matches the filters you picked." : EMPTY[kind].body}
            </EmptyState>
          ) : (
            <LedgerTable
              columns={columns}
              last={HISTORY_COLUMNS[kind].last}
              rows={rows.slice(0, drawn).map((row) => ledgerRow(kind, row))}
              byDay={sort !== "amount"}
              label={`Phoenix ${kind}, ${sort === "oldest" ? "oldest first" : sort === "amount" ? "largest amount first" : "newest first"}`}
            />
          )}
          {history.loaded && history.error && (
            <Notice tone="error" role="alert">
              Phoenix didn&apos;t answer just now, so the newest or the next rows may be missing. <RetryButton onRetry={history.retry} />
            </Notice>
          )}
          {history.loaded && (rows.length > drawn || history.more) && (
            <button type="button" className="btn btn-small history-more" onClick={showMore} disabled={waiting} aria-busy={waiting}>
              {waiting && <progress className="spinner spinner-small" aria-hidden="true" />}
              <ButtonLabel>{waiting ? "Loading…" : "Load more"}</ButtonLabel>
            </button>
          )}
        </div>
      </div>
    </>
  );
}
