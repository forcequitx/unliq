import type { UnliqEvent } from "@unliq/client";

import { accountName, formatUsdc } from "@/lib/format";
import { TERMS } from "@/lib/terms";
import type { AppState } from "@/lib/types";

import { EmptyState } from "./EmptyState";
import type { IconName, IconTone } from "./Icon";
import { LedgerTable } from "./LedgerTable";

/** Whether a sweep event settled a closed position instead of ending a safe window: the cross account settles only that way, and a
settle logs no score after it, while a window sweep logs the open position's score, zero only above 1,000 times its maintenance margin. */
const isSettle = (event: UnliqEvent) => event.subaccount === 0 || event.scoreAfter === 0n;

/** One Unliq event in a sentence. */
export function describeUnliqEvent(event: UnliqEvent): string {
  const where = accountName(event.subaccount).toLowerCase();
  switch (event.kind) {
    case "rescue":
      return `Rescued ${where} with ${formatUsdc(event.amount)}: score ${event.scoreBefore} to ${event.scoreAfter}`;
    case "sweep":
      if (isSettle(event)) return `Settled ${formatUsdc(event.secondary)} of rescue money after the positions in ${where} closed${event.amount > 0n ? `, moving its remaining ${formatUsdc(event.amount)} of collateral to the cross account` : ""} (fee ${formatUsdc(event.tertiary)})`;
      return `Returned ${formatUsdc(event.amount)} from ${where} to the cross account (fee ${formatUsdc(event.tertiary)})`;
    case "lock":
      return `Closed-period lock deposited ${formatUsdc(event.amount)} into ${where}`;
    case "arm":
      if (event.amount > 0n) return `Moved ${formatUsdc(event.amount)} from Jupiter Lend to the instant tier for ${where}`;
      if (event.tertiary > 0n) return `Lent ${formatUsdc(event.tertiary)} back to Jupiter Lend once ${where} no longer needed it`;
      return `Armed check for ${where}`;
    case "observe":
      return `Safety sample for ${where}: score ${event.scoreBefore}`;
    case "deposit":
      return `Deposited ${formatUsdc(event.amount)} (${formatUsdc(event.tertiary)} to Jupiter Lend)${event.secondary > 0n ? `, added ${formatUsdc(event.secondary)} to the tip escrow` : ""}`;
    case "relend":
      return `Re-lent ${formatUsdc(event.amount)} from the cross account (${formatUsdc(event.tertiary)} to Jupiter Lend)`;
    case "withdraw":
      return `Withdrew ${formatUsdc(event.amount)} (yield fee ${formatUsdc(event.tertiary)})${event.secondary > 0n ? `, took ${formatUsdc(event.secondary)} from the tip escrow` : ""}`;
    case "unit":
      return `Set ${where} limit to ${formatUsdc(event.amount)}, pin ${formatUsdc(event.secondary)}`;
    case "loss":
      return `${formatUsdc(event.amount)} did not come back from the closed ${where}; it counts against the weekly limit for ${TERMS.lossWindowDays} days`;
  }
}

/** Icon and colour for each kind of Unliq event: rescues and deposits read as good, arming as a warning, losses as danger. */
const EVENT_ICON: Record<UnliqEvent["kind"], { name: IconName; tone: IconTone }> = {
  rescue: { name: "lifebuoy", tone: "good" },
  sweep: { name: "undo", tone: "good" },
  lock: { name: "lock", tone: "info" },
  arm: { name: "bolt", tone: "warn" },
  observe: { name: "eye", tone: "info" },
  deposit: { name: "arrowDown", tone: "good" },
  relend: { name: "arrowDown", tone: "good" },
  withdraw: { name: "arrowUp", tone: "info" },
  unit: { name: "sliders", tone: "info" },
  loss: { name: "fire", tone: "bad" },
};

/** Unliq's own events for this wallet, newest first, as a ledger grouped by day. */
export function ActivityLog({ state }: { state: AppState }) {
  return (
    <section className="panel history" aria-labelledby="activity-title">
      <h2 id="activity-title" className="visually-hidden">
        Unliq activity
      </h2>
      <div className="history-body scroll-area">
        {state.events.length === 0 ? (
          <EmptyState icon="history" className="history-empty" title="No Unliq activity yet">
            Deposits, rescues and sweep-backs for this wallet appear here, each linked to Solscan.
          </EmptyState>
        ) : (
          <LedgerTable
            columns={[]}
            rows={state.events.map(({ signature, blockTime, event }, index) => ({
              id: `${signature}-${index}`,
              /** Solana can report no block time yet for a very recent transaction; such a row is placed at the current time. */
              time: blockTime === null ? Date.now() : blockTime * 1000,
              icon: EVENT_ICON[event.kind].name,
              tone: EVENT_ICON[event.kind].tone,
              title: describeUnliqEvent(event),
              side: null,
              cells: [],
              signature,
            }))}
            byDay
            label="Unliq events, newest first"
          />
        )}
      </div>
    </section>
  );
}
