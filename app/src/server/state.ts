import "server-only";

import {
  HISTORY_MAX_SIGNATURES,
  LEDGER_SIZE,
  MARKETS_RELOAD_MS,
  MARKETS_RETRY_MS,
  UNIT_SIZE,
  accountBytes,
  associatedTokenAddress,
  availableFunding,
  base64AccountData,
  configAddress,
  createUnliqRpc,
  crossSpare,
  decodeConfig,
  decodeLedger,
  decodePhoenixPermission,
  decodeUnit,
  jupiterWithdrawable,
  ledgerAddress,
  ledgerHistory,
  liquidationPriceAfterDeposit,
  livePerpAssets,
  loadPhoenixVenue,
  marketLookups,
  multipleAccounts,
  ownerAccounts,
  phoenixTraderAddress,
  readSubaccountRisk,
  reserveBalances,
  reserveValue,
  ticksToUsd,
  tokenAccountAmount,
  tokenExchangePrice,
  tradedSubaccounts,
  unitDraws,
  USDC,
  weeklyHeadroom,
  type LedgerEventRecord,
  type LedgerHistory,
  type UnliqMarkets,
  type UnliqRpc,
  type PhoenixMarketInfo,
  type PhoenixVenue,
} from "@unliq/client";
import { address, type Address } from "@solana/kit";

import { grantActive } from "@/lib/accountChecks";
import type { AppState, PositionView, SubaccountView } from "@/lib/types";
import { serverConfig } from "@/server/config";
import { ReadDeadlineError, ServerBusyError, logFailure } from "@/server/errors";

/** Fewer attempts and shorter timeouts than the keeper's: a dashboard read has a deadline, and the browser refreshes on its own. The
first retry waits about 1 s, as Helius advises; requests are paced to `serverConfig().rpcMaxRps` so a read never bursts into HTTP 429. */
const RPC_RETRY = { attempts: 3, baseDelayMs: 1_000, maxDelayMs: 4_000, timeoutMs: 10_000 };
/** Share of `rpcMaxRps` kept for history reads (exports and weekly reports), on a client of their own, so one export of thousands
of transactions never queues ahead of every wallet's state read. */
const HISTORY_RPC_SHARE = 0.25;
/** `rpc` serves state reads; `historyRpc` serves history reads at `HISTORY_RPC_SHARE` of the rate, so together they stay within it. */
type Venue = PhoenixVenue & { rpc: UnliqRpc; historyRpc: UnliqRpc; loadedAt: number };
let venueCache: Venue | null = null;
/** The load in progress, shared so concurrent callers never create a second RPC client, whose own pacing would double the rate. */
let venueLoad: Promise<Venue> | null = null;
let venueTriedAt = 0;

/** The shared RPC client, Phoenix reader and market setup, reloaded every `MARKETS_RELOAD_MS` so a Phoenix change reaches `relend`
without a restart. The first load is shared and retried on the next request if it fails; a due reload runs in the background
while callers keep the last good copy, and a failed one is tried again at most once per `MARKETS_RETRY_MS`. */
function venue(): Promise<Venue> {
  const now = Date.now();
  const due = !venueCache || (now - venueCache.loadedAt >= MARKETS_RELOAD_MS && now - venueTriedAt >= MARKETS_RETRY_MS);
  if (due && !venueLoad) {
    venueTriedAt = now;
    venueLoad = loadVenue().finally(() => {
      venueLoad = null;
    });
    if (venueCache) venueLoad.catch((error: unknown) => logFailure("Reloading Phoenix's market setup", error));
  }
  return venueCache ? Promise.resolve(venueCache) : venueLoad!;
}

async function loadVenue(): Promise<Venue> {
  const config = serverConfig();
  const loaded = await loadPhoenixVenue(config.rpcUrl, config.programId);
  const rpc = venueCache?.rpc ?? createUnliqRpc(config.rpcUrl, { minIntervalMs: 1_000 / (config.rpcMaxRps * (1 - HISTORY_RPC_SHARE)), retry: RPC_RETRY });
  const historyRpc = venueCache?.historyRpc ?? createUnliqRpc(config.rpcUrl, { minIntervalMs: 1_000 / (config.rpcMaxRps * HISTORY_RPC_SHARE), retry: RPC_RETRY });
  venueCache = { ...loaded, rpc, historyRpc, loadedAt: Date.now() };
  return venueCache;
}

/** Unliq's market configuration and Phoenix's perp market list, from the same cached read the state uses. */
export async function readMarkets(): Promise<{ markets: UnliqMarkets; perps: PhoenixMarketInfo[] }> {
  const { markets, perps } = await venue();
  return { markets, perps };
}

/** A wallet's finished read answers every request for this long, from any tab; only a `fresh` request starts another sooner. */
const STATE_REUSE_MS = 5_000;
/** A caller waits this long for a state read, then gets a `ReadDeadlineError` while the read runs on, so a struggling RPC cannot
hold a request open while the browser asks again. */
const STATE_DEADLINE_MS = 30_000;
const STATE_ENTRY_LIMIT = 500;
/** Most wallet reads running at once. Reads are queued on one paced RPC client, so without a cap a flood of different wallets would
keep the queue full (and spend the RPC plan) while every real reader times out. */
const MAX_STATE_READS = 20;
/** Shortest time between the starts of a wallet's `fresh` reads, whether or not the earlier one succeeded: one asked for sooner
waits out the rest of the gap. */
const FRESH_GAP_MS = STATE_REUSE_MS;
/** One wallet's latest read. */
type StateRead = { work: Promise<AppState>; settledAt: number | null };
const stateReads = new Map<string, StateRead>();
/** Reads still running, counted apart from `stateReads` because a `fresh` read replaces its wallet's entry while the earlier read runs on. */
let stateReadsRunning = 0;

const STATE_TIMEOUT_TEXT = "Reading this wallet took too long. The page tries again on its own.";

/** Live state for one wallet. Requests for the same wallet share one read (see `STATE_REUSE_MS`) and wait up to `STATE_DEADLINE_MS`;
a failed read is forgotten at once. `fresh`, sent after the owner's own transaction confirms, gets a read that starts after the
request (see `freshRead`). */
export function readState(ownerText: string, { fresh = false }: { fresh?: boolean } = {}): Promise<AppState> {
  if (fresh) return withDeadline(freshRead(ownerText), STATE_DEADLINE_MS, STATE_TIMEOUT_TEXT);
  const existing = stateReads.get(ownerText);
  const now = Date.now();
  if (existing && (existing.settledAt === null || now - existing.settledAt < STATE_REUSE_MS)) return withDeadline(existing.work, STATE_DEADLINE_MS, STATE_TIMEOUT_TEXT);
  return withDeadline(startStateRead(ownerText), STATE_DEADLINE_MS, STATE_TIMEOUT_TEXT);
}

/** Per wallet, the latest fresh read and when it started (null while queued); kept until it has ended and its gap has passed. */
type FreshRead = { work: Promise<AppState>; startedAt: number | null };
const freshReads = new Map<string, FreshRead>();

/** A read that starts after this call, and no sooner than `FRESH_GAP_MS` after the wallet's last fresh read started. A wallet has
at most one fresh read running and one queued behind it: a request while the queued one has not started shares it. */
function freshRead(ownerText: string): Promise<AppState> {
  const latest = freshReads.get(ownerText);
  if (latest && latest.startedAt === null) return latest.work;
  const gapLeft = latest?.startedAt ? latest.startedAt + FRESH_GAP_MS - Date.now() : 0;
  const before = Promise.all([latest?.work.then(() => undefined, () => undefined), gapLeft > 0 ? new Promise((resolve) => setTimeout(resolve, gapLeft)) : undefined]);
  const entry = { startedAt: null } as FreshRead;
  entry.work = before.then(() => {
    entry.startedAt = Date.now();
    return startStateRead(ownerText);
  });
  freshReads.set(ownerText, entry);
  const forget = () =>
    setTimeout(() => {
      if (freshReads.get(ownerText) === entry) freshReads.delete(ownerText);
    }, FRESH_GAP_MS);
  entry.work.then(forget, forget);
  return entry.work;
}

/** Starts a new read of `ownerText`'s state, recorded so later requests share it; refused while `MAX_STATE_READS` run. */
function startStateRead(ownerText: string): Promise<AppState> {
  if (stateReadsRunning >= MAX_STATE_READS) return Promise.reject(new ServerBusyError());
  if (stateReads.size >= STATE_ENTRY_LIMIT) {
    for (const [key, entry] of stateReads) if (entry.settledAt !== null) stateReads.delete(key);
  }
  stateReadsRunning++;
  const entry: StateRead = { work: loadState(ownerText), settledAt: null };
  stateReads.set(ownerText, entry);
  entry.work.then(
    () => {
      entry.settledAt = Date.now();
    },
    () => {
      if (stateReads.get(ownerText) === entry) stateReads.delete(ownerText);
    },
  ).finally(() => {
    stateReadsRunning--;
  });
  return entry.work;
}

/** Stops this caller waiting after `ms` with a `ReadDeadlineError` saying `message`, but leaves the read running, because other
callers share it. */
function withDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ReadDeadlineError(message)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

async function loadState(ownerText: string): Promise<AppState> {
  const { rpc, phoenix, markets, perps } = await venue();
  const owner = address(ownerText);
  /** Phoenix's list of traded subaccounts, asked for now and awaited once the units are known; a failure surfaces at that await. */
  const traded = tradedSubaccounts(phoenix, owner, [0]);
  traded.catch(() => undefined);
  const accounts = await ownerAccounts(markets, owner);
  const ownerUsdc = await associatedTokenAddress(owner, markets.jupiter.usdcMint);

  /** Every fixed account in one batched request, in this order. */
  const keys: Address[] = [
    markets.programId,
    await configAddress(markets.programId),
    accounts.ledger,
    markets.jupiter.lending,
    markets.jupiter.vault,
    markets.jupiter.liquidity,
    markets.jupiter.supplyPosition,
    ownerUsdc,
    accounts.guardUsdc,
    accounts.guardJl,
    accounts.permission,
    markets.phoenix.perpAssetMap,
    accounts.crossTrader,
  ];
  const [
    program,
    configAccount,
    ledgerAccount,
    lendingAccount,
    vaultAccount,
    liquidityAccount,
    supplyPositionAccount,
    ownerUsdcAccount,
    guardUsdcAccount,
    guardJlAccount,
    permissionAccount,
    perpAssetMapAccount,
    crossTraderAccount,
  ] = await multipleAccounts(rpc, keys);

  const config = configAccount ? decodeConfig(configAccount.data) : null;
  const ledger = ledgerAccount && ledgerAccount.data.length === LEDGER_SIZE ? decodeLedger(ledgerAccount.data) : null;
  /** The activity log's events, read beside everything below and awaited last; a failure surfaces at that await. */
  const recentEvents: Promise<LedgerEventRecord[]> = ledger
    ? ledgerHistory(rpc, accounts.ledger, { programId: markets.programId, owner, maxSignatures: RECENT_SIGNATURES, cache: boundedEventCache() }).then((history) => history.records)
    : Promise.resolve([]);
  recentEvents.catch(() => undefined);

  /** The owner's units: the owner sits at byte 8 of a unit; `as unknown as never` only satisfies Kit's branded filter type. */
  const unitAccounts = ledger
    ? await rpc
        .getProgramAccounts(markets.programId, {
          encoding: "base64",
          filters: [{ dataSize: BigInt(UNIT_SIZE) }, { memcmp: { offset: 8n, bytes: owner as unknown as never, encoding: "base58" } }],
        })
        .send()
    : [];
  const units = unitAccounts.map((account) => decodeUnit(base64AccountData(account.account.data)));

  const exchangePrice = lendingAccount ? tokenExchangePrice(lendingAccount.data) : 0n;
  const guardUsdc = guardUsdcAccount ? tokenAccountAmount(guardUsdcAccount.data) : 0n;
  const guardJl = guardJlAccount ? tokenAccountAmount(guardJlAccount.data) : 0n;
  const balances = ledger ? reserveBalances(ledger, guardUsdc, guardJl, exchangePrice) : { instant: 0n, lend: 0n };
  const value = reserveValue(balances);
  /** Owed fees the guard's idle USDC cannot pay, which a withdrawal first takes from Jupiter Lend (`cover_fees_owed`). */
  const idleUsdc = ledger && guardUsdc > ledger.escrow ? guardUsdc - ledger.escrow : 0n;
  const owedBeyondIdle = ledger && ledger.feesOwed > idleUsdc ? ledger.feesOwed - idleUsdc : 0n;
  const uncoveredFees = owedBeyondIdle < balances.lend ? owedBeyondIdle : balances.lend;
  const vaultBalance = vaultAccount ? tokenAccountAmount(vaultAccount.data) : 0n;
  const jupiterLimit = liquidityAccount && supplyPositionAccount ? jupiterWithdrawable(liquidityAccount.data, supplyPositionAccount.data) : 0n;
  const lendWithdrawable = vaultBalance < jupiterLimit ? vaultBalance : jupiterLimit;

  const live = await livePerpAssets(rpc, markets.phoenix.perpAssetMap, perpAssetMapAccount?.data ?? null);
  const lookup = marketLookups(perps, live);
  const crossRisk = await readSubaccountRisk(phoenix, rpc, accounts.crossTrader, lookup, crossTraderAccount?.data ?? null);
  const fundingWith = (spare: bigint) =>
    ledger ? availableFunding({ ledger, balances, lendWithdrawable, crossSpare: spare, crossHasPositions: crossRisk.positions.length > 0 }) : { best: 0n, guaranteed: 0n };
  const funding = fundingWith(crossRisk.exists ? crossSpare(crossRisk) : 0n);
  /** The cross account's own unit never draws cross money (the program's `cross_available` gives it none). */
  const crossUnitFunding = fundingWith(0n);
  const nowSecs = Math.floor(Date.now() / 1000);
  const limitLeft = ledger ? weeklyHeadroom(ledger, nowSecs) : null;
  const permission = ledger && permissionAccount ? decodePhoenixPermission(permissionAccount.data) : null;
  const protecting = grantActive(permission, nowSecs);

  /** The cross account, every traded subaccount and every unit's subaccount, in order. */
  const indexes = [...new Set([...(await traded), ...units.map((unit) => unit.subaccount)])].sort((a, b) => a - b);
  const isolated = indexes.filter((index) => index !== 0);
  const isolatedTraders = await Promise.all(isolated.map((index) => phoenixTraderAddress(owner, index)));
  const isolatedData = await multipleAccounts(rpc, isolatedTraders);
  /** Read side by side; the paced RPC client still starts their requests one at a time. */
  const isolatedRisks = await Promise.all(isolatedTraders.map((trader, at) => readSubaccountRisk(phoenix, rpc, trader, lookup, isolatedData[at]?.data ?? null)));

  const subaccounts: SubaccountView[] = [];
  for (const index of indexes) {
    const risk = index === 0 ? crossRisk : isolatedRisks[isolated.indexOf(index)]!;
    if (!risk.exists) continue;
    const unit = units.find((candidate) => candidate.subaccount === index) ?? null;
    const protection = !unit || unit.cap === 0n ? "off" : protecting ? "on" : "paused";
    const drawable = unit && protection === "on" ? unitDraws(unit, units, index === 0 ? crossUnitFunding : funding, limitLeft) : null;
    /** A rescue moves whole USDC only (`round_down_to_usdc` in `rescue.rs`), so the figures shown are rounded down the same way. */
    const draws = drawable ? { best: drawable.best - (drawable.best % USDC), guaranteed: drawable.guaranteed - (drawable.guaranteed % USDC) } : null;
    const positions: PositionView[] = risk.positions.map((position) => {
      const asset = live.get(position.assetId);
      const baseUnits = asset ? Number(position.baseLots) / 10 ** asset.baseLotDecimals : 0;
      const nowUsd = asset && position.liquidationPriceTicks !== null ? ticksToUsd(position.liquidationPriceTicks, asset) : null;
      const maintenanceRate = position.positionValue !== 0n ? Number(position.maintenance) / Math.abs(Number(position.positionValue)) : 0;
      const single = risk.positions.length === 1;
      const after = (draw: bigint) => (nowUsd !== null && single ? liquidationPriceAfterDeposit(nowUsd, baseUnits, maintenanceRate, Number(draw) / 1e6) : null);
      return {
        assetId: position.assetId,
        symbol: position.symbol,
        baseUnits,
        markUsd: asset ? ticksToUsd(position.markPriceTicks, asset) : null,
        positionValueUsd: Number(position.positionValue) / 1e6,
        liquidationNowUsd: nowUsd,
        liquidationBestUsd: draws ? after(draws.best) : null,
        liquidationGuaranteedUsd: draws ? after(draws.guaranteed) : null,
        afterHours: position.afterHours,
      };
    });
    subaccounts.push({ index, risk, unit, protection, draws, positions });
  }

  const events = await recentEvents;

  return {
    programId: markets.programId,
    programDeployed: Boolean(program?.executable),
    config,
    owner,
    ownerUsdc,
    walletUsdc: ownerUsdcAccount ? tokenAccountAmount(ownerUsdcAccount.data) : 0n,
    ledger,
    units,
    reserve: { ...balances, value, lendWithdrawable, uncoveredFees },
    subaccounts,
    permission,
    events,
    nowSecs,
  };
}

/** Newest ledger transactions read for the activity log on each state read. */
const RECENT_SIGNATURES = 20;
const EVENT_CACHE_LIMIT = 20_000;

/** Decoded events per confirmed transaction signature, shared by the activity log, the weekly report and the export. */
const eventCache = new Map<string, LedgerEventRecord[]>();

/** The event cache with room made for a read: while it holds `EVENT_CACHE_LIMIT` entries or more, the oldest (a Map lists its
keys in insertion order) are dropped, so a full cache never empties at once. */
function boundedEventCache() {
  for (const signature of eventCache.keys()) {
    if (eventCache.size < EVENT_CACHE_LIMIT) break;
    eventCache.delete(signature);
  }
  return eventCache;
}

/** Most history reads (exports and weekly reports) running at once; one export can queue thousands of RPC calls. */
const MAX_HISTORY_READS = 2;
/** A caller waits this long for a history read; the read runs on and fills the event cache, so asking again soon is quicker. */
const HISTORY_DEADLINE_MS = 60_000;
const HISTORY_TIMEOUT_TEXT = "Reading this wallet's history is taking a while. It keeps going, so try again in a moment.";
/** A history read back to `sinceSecs` (the whole history when unset). */
type HistoryRead = { sinceSecs: number | undefined; work: Promise<LedgerHistory | null> };
/** History reads running, by wallet; a wallet has at most one, which repeated requests share, and one wider read queued behind it. */
const historyReads = new Map<string, HistoryRead & { queued: HistoryRead | null }>();

/** Whether `read` holds everything a request back to `sinceSecs` needs; callers filter by time. */
const coversHistory = (read: HistoryRead, sinceSecs: number | undefined) => read.sinceSecs === undefined || (sinceSecs !== undefined && read.sinceSecs <= sinceSecs);

/** A wallet's Unliq events from its ledger's transactions since `sinceSecs` (all when unset), or null when it has no ledger. A
request shares the wallet's running read, or the one queued behind it, when that read's range covers it, and the first wider
request is queued; a still wider one, or a third wallet while `MAX_HISTORY_READS` run, is refused as busy. */
export function readHistory(ownerText: string, sinceSecs?: number): Promise<LedgerHistory | null> {
  const running = historyReads.get(ownerText);
  if (!running) {
    if (historyReads.size >= MAX_HISTORY_READS) return Promise.reject(new ServerBusyError());
    return withDeadline(startHistoryRead(ownerText, sinceSecs).work, HISTORY_DEADLINE_MS, HISTORY_TIMEOUT_TEXT);
  }
  if (coversHistory(running, sinceSecs)) return withDeadline(running.work, HISTORY_DEADLINE_MS, HISTORY_TIMEOUT_TEXT);
  if (running.queued && !coversHistory(running.queued, sinceSecs)) return Promise.reject(new ServerBusyError());
  running.queued ??= { sinceSecs, work: running.work.then(() => undefined, () => undefined).then(() => startHistoryRead(ownerText, sinceSecs).work) };
  return withDeadline(running.queued.work, HISTORY_DEADLINE_MS, HISTORY_TIMEOUT_TEXT);
}

/** Starts a history read as its wallet's running one. When it ends, the read queued behind it takes its place in `historyReads`
in the same turn, so the wallet keeps its one slot; with none queued, the wallet is forgotten. */
function startHistoryRead(ownerText: string, sinceSecs: number | undefined): HistoryRead {
  const entry: HistoryRead & { queued: HistoryRead | null } = { sinceSecs, work: loadHistory(ownerText, sinceSecs), queued: null };
  historyReads.set(ownerText, entry);
  const forget = () => {
    if (!entry.queued) historyReads.delete(ownerText);
  };
  entry.work.then(forget, forget);
  return entry;
}

async function loadHistory(ownerText: string, sinceSecs: number | undefined): Promise<LedgerHistory | null> {
  const { historyRpc, markets } = await venue();
  const owner = address(ownerText);
  const ledger = await ledgerAddress(markets.programId, owner);
  if (!(await accountBytes(historyRpc, ledger))) return null;
  return ledgerHistory(historyRpc, ledger, { programId: markets.programId, owner, sinceSecs, maxSignatures: HISTORY_MAX_SIGNATURES, cache: boundedEventCache() });
}
