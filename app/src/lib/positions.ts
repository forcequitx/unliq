import { formatUsdc } from "./format";
import type { PositionView, SubaccountView } from "./types";

/** How an account's protection reads under a position: protected with its limit, paused while the Phoenix permission is off, or
unprotected without a limit. */
export function protectionLine(view: SubaccountView): { tone: "good" | "warn" | "bad"; icon: "shield" | "warning"; text: string } {
  if (view.protection === "on") return { tone: "good", icon: "shield", text: `Protected · limit ${formatUsdc(view.unit?.cap ?? 0n)}` };
  if (view.protection === "paused") return { tone: "warn", icon: "warning", text: "Paused · Phoenix permission is off" };
  return { tone: "bad", icon: "warning", text: "Not protected" };
}

/** Unrealized profit or loss from Phoenix's entry price and the live mark; null when either is unknown. */
export function unrealized(position: PositionView, entryUsd: number | null | undefined): number | null {
  return entryUsd == null || position.markUsd === null ? null : (position.markUsd - entryUsd) * position.baseUnits;
}

/** The order position cards are shown in: accounts with a working limit, protected or paused (the cross account can carry a
limit like any isolated one), then unprotected isolated accounts, then the unprotected cross account. */
export const POSITION_ORDER: ((view: SubaccountView) => boolean)[] = [
  (view) => view.protection !== "off",
  (view) => view.protection === "off" && view.index > 0,
  (view) => view.protection === "off" && view.index === 0,
];
