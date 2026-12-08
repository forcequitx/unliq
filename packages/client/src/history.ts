/** The ledger's on-chain history: Unliq events read from its transactions, a weekly summary, and a CSV for tax records. */

import type { Address, GetSignaturesForAddressApi, GetTransactionApi, Rpc, Signature } from "@solana/kit";

import { SECS_PER_DAY, USDC } from "./constants";
import { eventsFromLogs, type UnliqEvent } from "./layouts";

export type LedgerEventRecord = { signature: string; blockTime: number | null; event: UnliqEvent };

export type LedgerHistory = {
  /** Newest first. */
  records: LedgerEventRecord[];
  /** False when `maxSignatures` was reached before `sinceSecs` or the ledger's first transaction. */
  complete: boolean;
};

/** Most ledger transactions one report or export reads; keeper safety samples add about four an hour while money is out. */
export const HISTORY_MAX_SIGNATURES = 3_000;
const SIGNATURE_PAGE = 1_000;
const TRANSACTION_CONCURRENCY = 4;

/** Reads `owner`'s Unliq events from the ledger's successful transactions, newest first, back to `sinceSecs` (or the start), at most
`maxSignatures` transactions. Only events `programId` logged count, and a transaction shared with other owners (batched samples or
closes) keeps only `owner`'s. `cache` holds each transaction's events for every owner, since confirmed transactions never change. */
export async function ledgerHistory(
  rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi>,
  ledger: Address,
  options: { programId: Address; owner: Address; sinceSecs?: number; maxSignatures: number; cache?: Map<string, LedgerEventRecord[]> },
): Promise<LedgerHistory> {
  const entries: { signature: Signature; blockTime: number | null }[] = [];
  let before: Signature | undefined;
  let complete = false;
  /** Failed transactions do not count toward `maxSignatures`, so pages are capped too: a ledger full of failed or spam transactions
  costs at most twice the pages a full read needs. */
  let pagesLeft = 2 * Math.ceil(options.maxSignatures / SIGNATURE_PAGE);
  while (entries.length < options.maxSignatures && pagesLeft-- > 0) {
    const limit = Math.min(SIGNATURE_PAGE, options.maxSignatures - entries.length);
    const page = await rpc.getSignaturesForAddress(ledger, { limit, before, commitment: "confirmed" }).send();
    const reachedSince = (blockTime: number | null) => options.sinceSecs !== undefined && blockTime !== null && blockTime < options.sinceSecs;
    for (const entry of page) {
      const blockTime = entry.blockTime === null ? null : Number(entry.blockTime);
      if (reachedSince(blockTime)) {
        complete = true;
        break;
      }
      if (!entry.err) entries.push({ signature: entry.signature, blockTime });
    }
    if (complete || page.length < limit) {
      complete = true;
      break;
    }
    before = page[page.length - 1]!.signature;
  }

  const decoded: LedgerEventRecord[][] = new Array(entries.length);
  let next = 0;
  /** One of the parallel readers. A failed read stops them all, so a failed history never keeps reading in the background; a
  transaction the RPC no longer has yields no events and marks the history incomplete. */
  const worker = async () => {
    while (next < entries.length) {
      const index = next++;
      const { signature, blockTime } = entries[index]!;
      const cached = options.cache?.get(signature);
      if (cached) {
        decoded[index] = cached;
        continue;
      }
      const transaction = await rpc
        .getTransaction(signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" })
        .send()
        .catch((error: unknown) => {
          next = entries.length;
          throw error;
        });
      const records = transaction ? eventsFromLogs(transaction.meta?.logMessages ?? [], options.programId).map((event) => ({ signature, blockTime, event })) : [];
      if (transaction) options.cache?.set(signature, records);
      else complete = false;
      decoded[index] = records;
    }
  };
  await Promise.all(Array.from({ length: Math.min(TRANSACTION_CONCURRENCY, entries.length) }, worker));
  return { records: decoded.flat().filter((record) => record.event.owner === options.owner), complete };
}

export type WeeklyReport = {
  fromSecs: number;
  toSecs: number;
  rescues: number;
  rescued: bigint;
  /** Rescued money back in the cross account, net of what a settle lost (the owner's own margin moved by a settle is not counted). */
  returned: bigint;
  /** Money that did not come back from closed positions. */
  lost: bigint;
  /** Save fees on swept money plus yield fees on withdrawals. */
  fees: bigint;
  keeperTips: bigint;
  locks: number;
  locked: bigint;
};

/** Sums the last 7 days of events up to `nowSecs`. */
export function weeklyReport(records: readonly LedgerEventRecord[], nowSecs: number): WeeklyReport {
  const fromSecs = nowSecs - 7 * SECS_PER_DAY;
  const report: WeeklyReport = { fromSecs, toSecs: nowSecs, rescues: 0, rescued: 0n, returned: 0n, lost: 0n, fees: 0n, keeperTips: 0n, locks: 0, locked: 0n };
  for (const { blockTime, event } of records) {
    if (blockTime === null || blockTime < fromSecs || blockTime > nowSecs) continue;
    report.keeperTips += event.tip;
    switch (event.kind) {
      case "rescue":
        report.rescues += 1;
        report.rescued += event.amount;
        break;
      case "sweep":
        /** `secondary` is the drawn money settled; `amount` can include the owner's own margin a settle moved. */
        report.returned += event.secondary;
        report.fees += event.tertiary;
        break;
      case "withdraw":
        report.fees += event.tertiary;
        break;
      case "loss":
        report.lost += event.amount;
        /** A settle's sweep event counts all the drawn money it settled; its loss event names the part that did not come back. */
        report.returned -= event.amount;
        break;
      case "lock":
        report.locks += 1;
        report.locked += event.amount;
        break;
    }
  }
  return report;
}

const usdc = (atoms: bigint) => {
  const sign = atoms < 0n ? "-" : "";
  const magnitude = atoms < 0n ? -atoms : atoms;
  return `${sign}${magnitude / USDC}.${(magnitude % USDC).toString().padStart(6, "0")}`;
};

/** The program logs `u64::MAX` as the score of an account with no positive collateral. */
const NO_COLLATERAL_SCORE = (1n << 64n) - 1n;
const scoreText = (score: bigint) => (score === NO_COLLATERAL_SCORE ? "no collateral" : score.toString());

/** USDC amount, fee and note per event kind. */
function csvFields(event: UnliqEvent): { amount: string; fee: string; note: string } {
  const where = event.subaccount === 0 ? "cross account" : `subaccount ${event.subaccount}`;
  switch (event.kind) {
    case "deposit":
      return { amount: usdc(event.amount), fee: "", note: `${usdc(event.tertiary)} to Jupiter Lend; tip escrow ${usdc(event.secondary)}` };
    case "relend":
      return { amount: usdc(event.amount), fee: "", note: `from the cross account back into the reserve; ${usdc(event.tertiary)} to Jupiter Lend` };
    case "withdraw":
      return { amount: usdc(event.amount), fee: usdc(event.tertiary), note: `yield fee; tip escrow ${usdc(event.secondary)}` };
    case "rescue":
      return { amount: usdc(event.amount), fee: "", note: `into ${where}; score ${scoreText(event.scoreBefore)} to ${scoreText(event.scoreAfter)}` };
    case "sweep":
      if (event.subaccount === 0) {
        return { amount: usdc(event.amount), fee: usdc(event.tertiary), note: `settled in the cross account; ${usdc(event.secondary)} of drawn money; save fee` };
      }
      return { amount: usdc(event.amount), fee: usdc(event.tertiary), note: `from ${where} to the cross account; save fee` };
    case "loss":
      return { amount: usdc(event.amount), fee: "", note: `did not come back from ${where}` };
    case "lock":
      return { amount: usdc(event.amount), fee: "", note: `closed-period lock into ${where}` };
    case "arm":
      if (event.tertiary > 0n) return { amount: usdc(event.tertiary), fee: "", note: "moved inside the reserve from the instant tier back to Jupiter Lend" };
      if (event.amount > 0n) return { amount: usdc(event.amount), fee: "", note: "moved inside the reserve from Jupiter Lend to the instant tier" };
      return { amount: "", fee: "", note: `prepared amount for ${where} set to ${usdc(event.secondary)}; nothing moved` };
    case "observe":
      return { amount: "", fee: "", note: `safety sample of ${where}, score ${scoreText(event.scoreBefore)}` };
    case "unit":
      return { amount: usdc(event.amount), fee: "", note: `limit set for ${where}; pin ${usdc(event.secondary)}` };
  }
}

/** One CSV cell: text a spreadsheet would run as a formula (a leading = + - @, tab or carriage return, unless it is a plain number)
gets a leading quote mark, and a cell with a quote, comma or line break is quoted. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** One row per event, oldest transaction first, amounts in USDC with 6 decimals and times in UTC. Events of one transaction keep
their log order, so a settle's sweep row comes before its loss row. */
export function eventsCsv(records: readonly LedgerEventRecord[]): string {
  const header = ["date_utc", "type", "subaccount", "amount_usdc", "fee_usdc", "keeper_tip_usdc", "note", "signature"];
  const transactions: LedgerEventRecord[][] = [];
  for (const record of records) {
    const last = transactions.at(-1);
    if (last && last[0]!.signature === record.signature) last.push(record);
    else transactions.push([record]);
  }
  const rows = transactions.reverse().flat().map(({ signature, blockTime, event }) => {
    const { amount, fee, note } = csvFields(event);
    const date = blockTime === null ? "" : new Date(blockTime * 1000).toISOString();
    return [date, event.kind, String(event.subaccount), amount, fee, event.tip > 0n ? usdc(event.tip) : "", note, signature];
  });
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}
