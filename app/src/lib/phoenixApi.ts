import { address } from "@solana/kit";
import { phoenixTraderAddress } from "@unliq/client";

import { publicConfig } from "./env";
import { MISSING_VALUE } from "./format";

/** Phoenix's own risk tier for an account, as its API reports it. */
export type RiskTier = "safe" | "atRisk" | "cancellable" | "liquidatable" | "backstopLiquidatable" | "highRisk";

type PhoenixPosition = {
  symbol: string;
  long: boolean;
  entryUsd: number | null;
  /** Phoenix's liquidation price; null when Phoenix reports none (it sends -1 when collateral covers any price). */
  liquidationUsd: number | null;
  stopLossesUsd: number[];
  takeProfitsUsd: number[];
};

export type PhoenixAccount = {
  index: number;
  collateralUsd: number;
  equityUsd: number | null;
  withdrawableUsd: number | null;
  unrealizedPnlUsd: number | null;
  riskTier: RiskTier | null;
  openOrders: number;
  /** Slot after which a recent deposit stops blocking withdrawals; null when no cooldown applies. */
  cooldownEndsSlot: number | null;
  positions: PhoenixPosition[];
};

export type PhoenixTraderState = { slot: number; accounts: PhoenixAccount[] };

export type HistoryKind = "trades" | "orders" | "liquidations" | "transfers" | "funding";

/** One row of Phoenix history in a single shape; `amount` is signed (USD for PnL and funding, USDC for transfers). */
export type HistoryRow = {
  id: string;
  kind: HistoryKind;
  time: number;
  symbol: string | null;
  account: number | null;
  side: "long" | "short" | null;
  title: string;
  detail: string;
  /** The row's figures as the history table's columns, in `HISTORY_COLUMNS` order for its kind. */
  facts: string[];
  /** An order's state (Open, Filled, Cancelled, Expired); null for every other kind. */
  status: string | null;
  amount: number | null;
  amountUnit: "usd" | "usdc";
  signature: string | null;
  tone: "neutral" | "bad";
};

export type HistoryPage = { rows: HistoryRow[]; nextCursor: string | null };

/** A market's trading session from Phoenix's calendar; markets without a calendar (crypto) trade all the time. */
export type MarketSession = { symbol: string; state: "open" | "afterHours"; nextChange: number | null; nextState: "open" | "afterHours" | null };

const TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 5_000;
/** Consecutive failed connections before the live feed stops trying; the page keeps refreshing on a timer instead. */
const MAX_RECONNECTS = 8;

class PhoenixApiError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly status: number | null,
  ) {
    super(message);
  }
}

/** GET from Phoenix's API with a timeout; a 429 is retried at most twice, waiting what `retry-after` asks (capped). */
async function phoenixGet(path: string, params: Record<string, string | number | undefined> = {}): Promise<unknown> {
  const url = new URL(path, publicConfig.phoenixApiUrl);
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    if (response.status === 429 && attempt < MAX_RETRIES) {
      const seconds = Number(response.headers.get("retry-after"));
      await new Promise((resolve) => setTimeout(resolve, Math.min(MAX_RETRY_WAIT_MS, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000 * (attempt + 1))));
      continue;
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = isRecord(body) && typeof body.error === "string" ? body.error : null;
      throw new PhoenixApiError(response.status === 429 ? "Phoenix is busy right now. Try again in a moment." : `Phoenix's API answered ${response.status}${code ? ` (${code})` : ""}.`, code, response.status);
    }
    return body;
  }
}

/** Phoenix answers 404 with these errors for a wallet that has never traded there. */
const UNKNOWN_TRADER = new Set(["User not found", "Trader not found"]);

/** GET one page of a wallet's history; null for a wallet Phoenix has never seen, whose history is empty. */
async function historyGet(path: string, params: Record<string, string | number | undefined>): Promise<unknown> {
  try {
    return await phoenixGet(path, params);
  } catch (error) {
    if (error instanceof PhoenixApiError && error.status === 404 && error.code !== null && UNKNOWN_TRADER.has(error.code)) return null;
    throw error;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === "string" ? value : typeof value === "number" ? String(value) : null);
function num(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}
/** Phoenix's token amounts arrive as `{ value, decimals, ui }`; `ui` is the decimal string. */
const amount = (value: unknown): number | null => (isRecord(value) ? num(value.ui) : null);
/** Timestamps come as ISO strings on most routes and as Unix seconds on liquidation history. */
function timeMs(value: unknown): number | null {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const numeric = num(value);
  return numeric === null ? null : numeric < 1e12 ? numeric * 1000 : numeric;
}
const RISK_TIERS: readonly RiskTier[] = ["safe", "atRisk", "cancellable", "liquidatable", "backstopLiquidatable", "highRisk"];
const riskTier = (value: unknown): RiskTier | null => (RISK_TIERS.includes(value as RiskTier) ? (value as RiskTier) : null);
const cursorOf = (body: Record<string, unknown>): string | null => (body.hasMore === false ? null : text(body.nextCursor));

/** Trigger prices arrive in ticks; the position's own entry price in ticks and in USD gives that market's conversion. */
function triggerPrices(position: Record<string, unknown>, keys: string[], usdPerTick: number | null): number[] {
  if (usdPerTick === null) return [];
  return keys.flatMap((key) =>
    list(position[key]).flatMap((entry) => {
      if (!isRecord(entry) || (entry.status !== undefined && entry.status !== "active") || !isRecord(entry.trigger)) return [];
      const ticks = num(entry.trigger.triggerPriceTicks);
      return ticks !== null && ticks > 0 ? [ticks * usdPerTick] : [];
    }),
  );
}

function parseAccount(raw: unknown): PhoenixAccount | null {
  if (!isRecord(raw)) return null;
  const index = num(raw.subaccountIndex);
  if (index === null) return null;
  const margin = isRecord(raw.margin) ? raw.margin : null;
  const marginPositions = margin && isRecord(margin.positions) ? margin.positions : {};
  const positions = list(raw.positions).flatMap((entry): PhoenixPosition[] => {
    if (!isRecord(entry) || typeof entry.symbol !== "string") return [];
    const lots = num(entry.basePositionLots);
    if (lots === null || lots === 0) return [];
    const entryUsd = num(entry.entryPriceUsd);
    const entryTicks = num(entry.entryPriceTicks);
    const usdPerTick = entryUsd !== null && entryTicks !== null && entryTicks > 0 ? entryUsd / entryTicks : null;
    const positionMargin = marginPositions[entry.symbol];
    const liquidation = isRecord(positionMargin) ? amount(positionMargin.liquidationPrice) : null;
    return [
      {
        symbol: entry.symbol,
        long: lots > 0,
        entryUsd,
        liquidationUsd: liquidation !== null && liquidation > 0 ? liquidation : null,
        stopLossesUsd: triggerPrices(entry, ["stopLossTriggers", "conditionalStopLossTriggers"], usdPerTick),
        takeProfitsUsd: triggerPrices(entry, ["takeProfitTriggers", "conditionalTakeProfitTriggers"], usdPerTick),
      },
    ];
  });
  const cooldown = isRecord(raw.cooldownStatus) ? raw.cooldownStatus : null;
  const lastDeposit = cooldown ? num(cooldown.lastDepositSlot) : null;
  const period = cooldown ? num(cooldown.cooldownPeriodInSlots) : null;
  return {
    index,
    collateralUsd: (num(raw.collateral) ?? 0) / 1e6,
    equityUsd: margin ? amount(margin.effectiveCollateral) : null,
    withdrawableUsd: margin ? amount(margin.withdrawableQuoteCollateral) : null,
    unrealizedPnlUsd: margin ? amount(margin.unrealizedPnl) : null,
    riskTier: margin ? riskTier(margin.riskTier) : null,
    openOrders: list(raw.orders).reduce<number>((total, group) => total + (isRecord(group) ? list(group.orders).length : 0), 0),
    cooldownEndsSlot: lastDeposit !== null && period !== null && period > 0 ? lastDeposit + period : null,
    positions,
  };
}

/** Every Phoenix account (cross and isolated) of a wallet with Phoenix's margin figures; an empty list when it has none. */
export async function fetchTraderState(owner: string): Promise<PhoenixTraderState> {
  const body = await phoenixGet(`/v1/trader/state/${encodeURIComponent(owner)}`);
  if (!isRecord(body)) throw new PhoenixApiError("Phoenix sent an unreadable account state.", null, null);
  const snapshot = isRecord(body.snapshot) ? body.snapshot : {};
  return { slot: num(body.slot) ?? 0, accounts: list(snapshot.subaccounts).flatMap((raw) => parseAccount(raw) ?? []) };
}

const usd = (value: number) => `$${value.toLocaleString("en-US", { maximumFractionDigits: value >= 1000 ? 0 : value >= 1 ? 2 : 6 })}`;
const qty = (value: number) => Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 6 });
const sideOf = (value: unknown): "long" | "short" | null => {
  if (value === 0) return "long";
  if (value === 1) return "short";
  const lower = typeof value === "string" ? value.toLowerCase() : "";
  return /bid|buy|long/.test(lower) ? "long" : /ask|sell|short/.test(lower) ? "short" : null;
};
/** Rows asked for per history request. Phoenix cuts it to each list's maximum (1,000 for orders and trades, 2,000 for funding, 100
for liquidations) and its cursor continues from where the page ends, so one request usually holds a wallet's whole history. */
export const HISTORY_PAGE_ROWS = 1000;

/** Column headings of the history table for each kind after Account, matching each row's `facts`; the last heading is the amount
or status. `linked` is true where Phoenix gives each row its transaction (orders and funding come without one). */
export const HISTORY_COLUMNS: Record<HistoryKind, { facts: string[]; last: string; linked: boolean }> = {
  trades: { facts: ["Type", "Price", "Fee"], last: "Realized PnL", linked: true },
  orders: { facts: ["Type", "Price", "Filled"], last: "Status", linked: false },
  liquidations: { facts: ["Phoenix price", "Position"], last: "Amount", linked: true },
  transfers: { facts: ["Balance after"], last: "Amount", linked: true },
  funding: { facts: ["Rate"], last: "Amount", linked: false },
};
const TRADE_TYPE: Record<string, string> = { liquidation: "Liquidation", adl: "Auto-deleveraging", limit: "Limit order" };

function tradeRow(raw: unknown, index: number): HistoryRow | null {
  if (!isRecord(raw)) return null;
  const time = timeMs(raw.timestamp);
  const size = num(raw.baseLotsDelta);
  const price = num(raw.price);
  if (time === null || size === null || price === null || typeof raw.marketSymbol !== "string") return null;
  const pnl = num(raw.realizedPnl) ?? 0;
  const type = text(raw.tradeType) ?? "trade";
  const typeLabel = TRADE_TYPE[type] ?? "Market order";
  const fee = usd(num(raw.fees) ?? 0);
  return {
    id: text(raw.fillId) ?? `${text(raw.signature) ?? "trade"}-${text(raw.eventIndex) ?? index}`,
    kind: "trades",
    time,
    symbol: raw.marketSymbol,
    account: num(raw.subaccountIndex),
    side: size >= 0 ? "long" : "short",
    title: `${size >= 0 ? "Bought" : "Sold"} ${qty(size)} ${raw.marketSymbol}`,
    detail: `${typeLabel} at ${usd(price)} · fee ${fee}`,
    facts: [typeLabel, usd(price), fee],
    status: null,
    amount: pnl !== 0 ? pnl : null,
    amountUnit: "usd",
    signature: text(raw.signature),
    tone: type === "liquidation" || type === "adl" ? "bad" : "neutral",
  };
}

/** Phoenix keeps two order lists. "every" (orders_v2) has every order with its full size and type, but misses a few orders that
rested on the book; "resting" (order-history) has only orders that rested on the book, and none for some isolated accounts. */
type OrderSource = "every" | "resting";

/** One order as a row, with `at`, the time its source is sorted by, and `match`, the market and sequence number naming a booked
order in both sources (null for an order that never rested on the book). */
type OrderEntry = { row: HistoryRow; at: number; match: string | null };

export type OrderPage = { entries: OrderEntry[]; nextCursor: string | null };

const ORDER_STATUS: Record<string, string> = { active: "Open", open: "Open", filled: "Filled", cancelled: "Cancelled", expired: "Expired" };
/** Orders Phoenix placed for the trader, by the instruction that placed them; the rest are the trader's own limit or market orders. */
const ORDER_TYPE: Record<string, string> = { LiquidateViaMarketOrder: "Liquidation", ExecuteStopLoss: "Stop-loss", ExecuteConditionalOrders: "TP/SL" };

/** The time in an orders_v2 sort key ("ohp1:<microseconds>:<slot>:…"): the block time of the order's latest fill, cancel or placement. */
function sortKeyTime(value: unknown): number | null {
  const micros = num(text(value)?.split(":")[1]);
  return micros === null ? null : Math.floor(micros / 1000);
}

function orderRow(fields: { id: string; time: number; symbol: string; account: number | null; side: "long" | "short" | null; size: number; filled: number; price: number | null; limit: boolean; type: string; status: string; flags: string }): HistoryRow {
  const { id, time, symbol, account, side, size, filled, price, limit, type, status, flags } = fields;
  return {
    id,
    kind: "orders",
    time,
    symbol,
    account,
    side,
    title: `${side === "short" ? "Sell" : "Buy"} ${qty(size)} ${symbol}${limit && price ? ` at ${usd(price)}` : ""}`,
    detail: `${type} · ${status} · ${qty(filled)} filled${flags ? ` · ${flags}` : ""}`,
    facts: [type, price ? usd(price) : MISSING_VALUE, `${qty(filled)} of ${qty(size)}${flags ? ` · ${flags}` : ""}`],
    status,
    amount: null,
    amountUnit: "usd",
    signature: null,
    tone: type === "Liquidation" ? "bad" : "neutral",
  };
}

/** An order from orders_v2: its full size, what filled when it was placed plus what filled on the book, and its latest event's
time. A market order's price is its average fill. */
function everyOrderEntry(raw: unknown): OrderEntry | null {
  if (!isRecord(raw) || typeof raw.marketSymbol !== "string" || !isRecord(raw.intended)) return null;
  const at = sortKeyTime(raw.sortKey) ?? timeMs(raw.createdAt);
  if (at === null) return null;
  const intended = raw.intended;
  const before = isRecord(raw.fillBeforePlacement) ? raw.fillBeforePlacement : null;
  const placed = isRecord(raw.placedOrder) ? raw.placedOrder : null;
  const current = isRecord(raw.currentOrderState) ? raw.currentOrderState : null;
  const size = num(intended.baseQty) ?? 0;
  const filled = (num(before?.totalBaseQtyFilled) ?? 0) + (num(current?.filledBaseQty) ?? 0);
  const bookStatus = text(current?.orderStatus);
  const status =
    raw.status === "failed" ? "Failed" : bookStatus !== null ? (ORDER_STATUS[bookStatus] ?? bookStatus) : filled <= 0 ? "Not filled" : filled < size * (1 - 1e-9) ? "Partly filled" : "Filled";
  const limit = raw.orderType === "limit";
  const sequence = text(placed?.orderSequenceNumber);
  return {
    at,
    match: sequence === null ? null : `${raw.marketSymbol}:${sequence}`,
    row: orderRow({
      id: `order-${text(raw.slot)}-${text(raw.slotIndex)}-${text(raw.instructionIndex)}-${text(raw.eventIndex)}`,
      time: at,
      symbol: raw.marketSymbol,
      account: num(raw.traderSubaccountIndex),
      side: sideOf(intended.side),
      size,
      filled,
      price: num(raw.price),
      limit,
      type: ORDER_TYPE[text(raw.instructionType) ?? ""] ?? (limit ? "Limit" : "Market"),
      status,
      flags: [raw.isReduceOnly === true ? "reduce-only" : null, intended.isPostOnly === true ? "post-only" : null].filter(Boolean).join(", "),
    }),
  };
}

/** An order from order-history, which reports neither its account nor anything filled before it rested; its source is sorted by
placement, and the row shows its latest event like orders_v2 does. */
function restingOrderEntry(raw: unknown): OrderEntry | null {
  if (!isRecord(raw) || typeof raw.marketSymbol !== "string") return null;
  const at = timeMs(raw.placedAt);
  const sequence = text(raw.orderSequenceNumber);
  if (at === null || sequence === null) return null;
  const bookStatus = text(raw.status) ?? "";
  return {
    at,
    match: `${raw.marketSymbol}:${sequence}`,
    row: orderRow({
      id: `order-${raw.marketSymbol}-${sequence}`,
      time: timeMs(raw.completedAt) ?? at,
      symbol: raw.marketSymbol,
      account: null,
      side: sideOf(raw.side),
      size: num(raw.baseQty) ?? 0,
      filled: num(raw.filledBaseQty) ?? 0,
      price: num(raw.price),
      limit: true,
      type: raw.isStopLoss === true || raw.isConditionalOrder === true ? "TP/SL" : "Limit",
      status: ORDER_STATUS[bookStatus] ?? (bookStatus || "Order"),
      flags: raw.isReduceOnly === true ? "reduce-only" : "",
    }),
  };
}

/** What one liquidation record says about this wallet's position: its side, price, whether it closed, and the wallet's collateral
change, each null where that kind of record does not report it. */
type LiquidationFacts = { title: string; side: "long" | "short" | null; price: number | null; closed: boolean | null; amount: number | null; tone: "neutral" | "bad" };

/** Phoenix's three liquidation records. A market liquidation reports Phoenix's price and whether the position closed; a backstop
transfer reports its value after the haircut and the collateral change; an auto-deleverage names both accounts and their changes. */
function liquidationFacts(raw: Record<string, unknown>, label: string): LiquidationFacts {
  const size = num(raw.size) ?? 0;
  const perUnit = (value: number | null) => (value !== null && size > 0 ? Math.abs(value) / size : null);
  if (raw.kind === "backstop") {
    return { title: `Backstop liquidation: ${label}`, side: null, price: perUnit(num(raw.quoteSize)), closed: null, amount: num(raw.liquidateeCollateralChange), tone: "bad" };
  }
  if (raw.kind === "adl") {
    const own = raw.role === "adl_closed_long" ? raw.closedLong : raw.role === "adl_closed_short" ? raw.closedShort : raw.role === "adl_in_profit" ? raw.inProfitAccount : null;
    if (typeof own !== "string") return { title: `Started auto-deleveraging: ${label}`, side: null, price: perUnit(num(raw.atLossCloseValue)), closed: null, amount: null, tone: "neutral" };
    const inProfit = own === raw.inProfitAccount;
    return {
      title: `Auto-deleveraged: ${label}`,
      side: own === raw.closedLong ? "long" : own === raw.closedShort ? "short" : null,
      price: perUnit(num(inProfit ? raw.inProfitCloseValue : raw.atLossCloseValue)),
      closed: null,
      amount: num(inProfit ? raw.inProfitCollateralChange : raw.atLossCollateralChange),
      tone: "bad",
    };
  }
  return { title: `Liquidated: ${label}`, side: sideOf(raw.side), price: num(raw.price), closed: typeof raw.positionClosed === "boolean" ? raw.positionClosed : null, amount: null, tone: "bad" };
}

function liquidationRow(raw: unknown): HistoryRow | null {
  if (!isRecord(raw) || typeof raw.symbol !== "string") return null;
  const time = timeMs(raw.timestamp);
  if (time === null) return null;
  const facts = liquidationFacts(raw, `${qty(num(raw.size) ?? 0)} ${raw.symbol}`);
  const position = facts.closed === null ? null : facts.closed ? "Closed" : "Reduced";
  return {
    id: `liq-${text(raw.signature) ?? time}-${text(raw.eventIndex) ?? ""}`,
    kind: "liquidations",
    time,
    symbol: raw.symbol,
    account: num(raw.subaccountIndex),
    side: facts.side,
    title: facts.title,
    detail: `${facts.price ? `Phoenix price ${usd(facts.price)}` : "Phoenix liquidation"}${position ? ` · position ${position.toLowerCase()}` : ""}`,
    facts: [facts.price ? usd(facts.price) : MISSING_VALUE, position ?? MISSING_VALUE],
    status: null,
    amount: facts.amount,
    amountUnit: "usd",
    signature: text(raw.signature),
    tone: facts.tone,
  };
}

const CATEGORY: Record<string, string> = { deposit: "Deposit", withdrawal: "Withdrawal", transfer: "Moved between accounts", swap: "Swap", liquidation: "Liquidation" };

function transferRow(raw: unknown): HistoryRow | null {
  if (!isRecord(raw)) return null;
  const time = timeMs(raw.timestamp);
  const value = num(raw.amount);
  if (time === null || value === null) return null;
  const symbol = text(raw.symbol) ?? "USDC";
  const decimals = symbol === "SOL" ? 9 : 6;
  const after = num(raw.balanceAfter);
  const category = text(raw.category) ?? "transfer";
  const balanceAfter = after !== null ? (after / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 2 }) : null;
  return {
    id: `coll-${text(raw.slot) ?? time}-${text(raw.eventIndex) ?? ""}-${text(raw.traderSubaccountIndex) ?? ""}`,
    kind: "transfers",
    time,
    symbol: null,
    account: num(raw.traderSubaccountIndex),
    side: null,
    title: `${CATEGORY[category] ?? category}${symbol !== "USDC" ? ` (${symbol})` : ""}`,
    detail: after !== null ? `Balance after ${balanceAfter} ${symbol}` : symbol,
    facts: [after !== null ? `${balanceAfter} ${symbol}` : MISSING_VALUE],
    status: null,
    amount: value / 10 ** decimals,
    amountUnit: "usdc",
    signature: text(raw.signature),
    tone: category === "liquidation" ? "bad" : "neutral",
  };
}

function fundingRow(raw: unknown): HistoryRow | null {
  if (!isRecord(raw) || typeof raw.symbol !== "string") return null;
  const time = timeMs(raw.timestamp);
  const payment = num(raw.fundingPayment);
  if (time === null || payment === null) return null;
  const rate = num(raw.fundingRatePercentage);
  const side = sideOf(raw.positionSide);
  return {
    id: `fund-${time}-${raw.symbol}-${text(raw.subaccountIndex) ?? ""}`,
    kind: "funding",
    time,
    symbol: raw.symbol,
    account: num(raw.subaccountIndex),
    side,
    title: `Funding on ${raw.symbol}`,
    detail: rate !== null ? `Rate ${rate.toFixed(4)}%` : "Hourly funding",
    facts: [rate !== null ? `${rate.toFixed(4)}%` : MISSING_VALUE],
    status: null,
    amount: payment,
    amountUnit: "usd",
    signature: null,
    tone: "neutral",
  };
}

/** History kinds that come from one Phoenix list; orders come from two (`fetchOrders`, `mergeOrders`). */
export type ListedHistoryKind = Exclude<HistoryKind, "orders">;

/** One page of a wallet's Phoenix history, newest first; `symbol` narrows trades, liquidations and funding server-side. */
export async function fetchHistory(kind: ListedHistoryKind, owner: string, cursor: string | null, symbol: string | null, rows: number): Promise<HistoryPage> {
  const who = encodeURIComponent(owner);
  const symbolFilter = symbol ?? undefined;
  const after = cursor ?? undefined;
  const page = (body: unknown, key: "data" | "events", parse: (raw: unknown, index: number) => HistoryRow | null): HistoryPage => {
    if (!isRecord(body)) return { rows: [], nextCursor: null };
    return { rows: list(body[key]).flatMap((raw, index) => parse(raw, index) ?? []), nextCursor: cursorOf(body) };
  };
  switch (kind) {
    case "trades":
      return page(await historyGet(`/v1/trader/${who}/trades-history`, { limit: rows, cursor: after, marketSymbol: symbolFilter }), "data", tradeRow);
    case "liquidations":
      return page(await historyGet(`/v1/users/${who}/liquidation-history`, { limit: rows, cursor: after, symbol: symbolFilter }), "data", liquidationRow);
    case "transfers":
      return page(await historyGet(`/v1/trader/${who}/collateral-history-v2`, { limit: rows, nextCursor: after }), "data", transferRow);
    case "funding":
      return page(await historyGet(`/v1/trader/${who}/funding-history`, { limit: rows, cursor: after, symbol: symbolFilter }), "events", fundingRow);
  }
}

/** One page of one order source, in that source's order. orders_v2 is read through the wallet's cross trader account, as Phoenix's
own app does; it lists the orders of every account of the wallet. */
export async function fetchOrders(source: OrderSource, owner: string, cursor: string | null, symbol: string | null, rows: number): Promise<OrderPage> {
  const body =
    source === "every"
      ? await historyGet(`/v1/traders/${await phoenixTraderAddress(address(owner), 0)}/orders_v2`, { limit: rows, cursor: cursor ?? undefined, market_symbol: symbol ?? undefined })
      : await historyGet(`/v1/trader/${encodeURIComponent(owner)}/order-history`, { limit: rows, cursor: cursor ?? undefined, marketSymbol: symbol ?? undefined });
  if (!isRecord(body)) return { entries: [], nextCursor: null };
  const parse = source === "every" ? everyOrderEntry : restingOrderEntry;
  return { entries: list(body.data).flatMap((raw) => parse(raw) ?? []), nextCursor: cursorOf(body) };
}

/** The oldest time a source's loaded pages cover: all of time once its last page is loaded. */
function coveredSince(pages: readonly OrderPage[]): number {
  if (pages.at(-1)?.nextCursor === null) return -Infinity;
  return Math.min(...pages.flatMap((page) => page.entries.map((entry) => entry.at)));
}

/** Both order sources as one list. Every orders_v2 order is kept, and an order-history order is added only when orders_v2 lacks it.
Rows show down to the oldest time both sources cover, so loading more never adds a row above one already shown; an order-history
order's orders_v2 twin is sorted by a later event, so it is always loaded by then. `behind` names the sources to load next. */
export function mergeOrders(every: readonly OrderPage[], resting: readonly OrderPage[]): { rows: HistoryRow[]; more: boolean; behind: OrderSource[] } {
  const covered = { every: coveredSince(every), resting: coveredSince(resting) };
  const since = Math.max(covered.every, covered.resting);
  const listed = new Set(every.flatMap((page) => page.entries.flatMap((entry) => entry.match ?? [])));
  const rows = [
    ...every.flatMap((page) => page.entries.filter((entry) => entry.at >= since)),
    ...resting.flatMap((page) => page.entries.filter((entry) => entry.at >= since && entry.match !== null && !listed.has(entry.match))),
  ].map((entry) => entry.row);
  const behind = (["every", "resting"] as const).filter((source) => covered[source] !== -Infinity && covered[source] === since);
  return { rows, more: behind.length > 0, behind };
}

/** The market's session from Phoenix's calendar, or null for a market with no calendar (it never closes). */
export async function fetchMarketSession(symbol: string): Promise<MarketSession | null> {
  try {
    const body = await phoenixGet(`/v1/market/${encodeURIComponent(symbol)}/next-market-calendar-transition`);
    if (!isRecord(body)) return null;
    const state = body.currentState === "afterHours" ? "afterHours" : "open";
    const next = body.nextMarketState === "afterHours" ? "afterHours" : body.nextMarketState === "open" ? "open" : null;
    return { symbol, state, nextChange: timeMs(body.utcNextTransition), nextState: next };
  } catch (error) {
    if (error instanceof PhoenixApiError && error.code === "market_calendar_not_configured") return null;
    throw error;
  }
}

/** Opens Phoenix's trader-state feed for a wallet and calls `onChange` for every snapshot or change it pushes; returns a closer. */
export function watchTraderState(owner: string, onChange: () => void, onStatus: (live: boolean) => void): () => void {
  let socket: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let timer: number | undefined;
  const connect = () => {
    socket = new WebSocket(publicConfig.phoenixWsUrl);
    socket.onopen = () => {
      socket?.send(JSON.stringify({ type: "subscribe", subscription: { channel: "traderState", authority: owner, traderPdaIndex: 0 } }));
    };
    socket.onmessage = (event) => {
      try {
        const message: unknown = JSON.parse(String(event.data));
        if (!isRecord(message) || message.channel !== "traderState" || message.authority !== owner) return;
        /** The feed counts as live, and the backoff resets, only once it delivers this wallet's state, so a server that accepts and
        then drops the socket is neither shown as live nor retried every second. */
        retry = 0;
        onStatus(true);
        onChange();
      } catch {
        /** A frame that is not JSON carries nothing for this wallet. */
      }
    };
    socket.onclose = () => {
      /** A socket closed on purpose (the wallet changed) reports nothing, or its late close would mark the next wallet's feed down. */
      if (closed) return;
      onStatus(false);
      if (retry >= MAX_RECONNECTS) return;
      timer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
    };
  };
  connect();
  return () => {
    closed = true;
    window.clearTimeout(timer);
    socket?.close();
  };
}
