"use client";

import { DEFAULT_POLICY, effectiveTrigger } from "@unliq/client";
import { useState } from "react";

import { accountName, scoreLevel } from "@/lib/format";
import type { PhoenixTraderState } from "@/lib/phoenixApi";
import { unrealized } from "@/lib/positions";
import { TERMS } from "@/lib/terms";
import type { AppState, SubaccountView } from "@/lib/types";
import type { useUnliqActions } from "@/lib/useUnliqActions";

import { ButtonLabel } from "./ButtonParts";
import { EmptyState } from "./EmptyState";
import { Icon } from "./Icon";
import { IdleAccountCard, PositionCard } from "./PositionCard";
import { PositionDetails } from "./PositionDetails";
import { ProtectDialog } from "./ProtectDialog";
import { SelectMenu, type SelectOption } from "./SelectMenu";

type SortKey = "risk" | "value" | "pnl" | "token";
type SideFilter = "all" | "long" | "short";

const SORTS: SelectOption<SortKey>[] = [
  { value: "risk", label: "Closest to liquidation" },
  { value: "value", label: "Largest position" },
  { value: "pnl", label: "Biggest loss first" },
  { value: "token", label: "Token A to Z" },
];

const SIDES: { value: SideFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "long", label: "Long" },
  { value: "short", label: "Short" },
];

type Props = {
  state: AppState;
  phoenix: PhoenixTraderState | undefined;
  /** Phoenix's account details are still on their way; the cards' entry and PnL show placeholders. */
  phoenixLoading: boolean;
  actions: ReturnType<typeof useUnliqActions>;
  isOwner: boolean;
  account: number | null;
  onAccount: (account: number | null) => void;
  onEditPolicy: () => void;
  /** Phoenix's logo for each market symbol, when it lists one. */
  logos: ReadonlyMap<string, string>;
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Every open position as a gauge card, with a search over tokens and account names, a Long/Short switch, account and sort lists
and the rescue policy; protected accounts without a position follow the positions. A card opens its details in a side panel. */
export function PositionsPage({ state, phoenix, phoenixLoading, actions, isOwner, account, onAccount, onEditPolicy, logos }: Props) {
  const [query, setQuery] = useState("");
  const [side, setSide] = useState<SideFilter>("all");
  const [sort, setSort] = useState<SortKey>("risk");
  /** The account (and position symbol, null for the account alone) whose side panel shows, kept while the panel closes. */
  const [details, setDetails] = useState<{ index: number; symbol: string | null; open: boolean } | null>(null);
  const [protecting, setProtecting] = useState<{ index: number; open: boolean; opening: number } | null>(null);
  const ledger = state.ledger;
  const canEdit = isOwner && Boolean(ledger);
  const arm = ledger?.armScore ?? TERMS.defaultArmScore;
  const scoreOf = (view: SubaccountView) => {
    const trigger = Number(effectiveTrigger(ledger ?? DEFAULT_POLICY, view.risk.maintenance, view.risk.cancelMargin));
    return { arm, trigger, level: scoreLevel(view.risk.score, arm, trigger) };
  };
  const phoenixOf = (view: SubaccountView) => phoenix?.accounts.find((candidate) => candidate.index === view.index);

  const all = state.subaccounts.flatMap((view) =>
    view.positions.map((position) => {
      const entryUsd = phoenixOf(view)?.positions.find((candidate) => candidate.symbol === position.symbol)?.entryUsd ?? null;
      return { view, position, entryUsd, pnl: unrealized(position, entryUsd) };
    }),
  );
  const idle = state.subaccounts.filter((view) => view.positions.length === 0 && view.unit !== null);
  const listed = [...new Set([...all.map(({ view }) => view.index), ...idle.map((view) => view.index)])].sort((a, b) => a - b);
  /** The picked account, or all accounts once the picked one is no longer listed (its last position closed). */
  const selected = account !== null && listed.includes(account) ? account : null;
  const accountOptions: SelectOption<string>[] = [{ value: "all", label: "All accounts" }, ...listed.map((index) => ({ value: String(index), label: accountName(index) }))];

  const rank = ({ position, pnl }: (typeof all)[number]): number | string => {
    if (sort === "token") return position.symbol;
    if (sort === "value") return -Math.abs(position.positionValueUsd);
    if (sort === "pnl") return pnl ?? Infinity;
    return position.liquidationNowUsd === null || position.markUsd === null ? Infinity : Math.abs(position.markUsd - position.liquidationNowUsd) / position.markUsd;
  };
  const compare = (a: number | string, b: number | string) => (typeof a === "string" && typeof b === "string" ? a.localeCompare(b) : Number(a) - Number(b));

  const needle = query.trim().toLowerCase();
  /** The search and side switch exist only while positions do; a search left over from closed positions filters nothing. */
  const filtering = all.length > 0 && (needle !== "" || side !== "all");
  const shown = all
    .filter(
      ({ view, position }) =>
        (selected === null || view.index === selected) &&
        (side === "all" || (side === "long") === position.baseUnits > 0) &&
        (needle === "" || position.symbol.toLowerCase().includes(needle) || accountName(view.index).toLowerCase().includes(needle)),
    )
    .sort((a, b) => compare(rank(a), rank(b)));
  const shownIdle = filtering ? [] : idle.filter((view) => selected === null || view.index === selected);

  const detailsView = details ? state.subaccounts.find((view) => view.index === details.index) : undefined;
  const protectView = protecting ? state.subaccounts.find((view) => view.index === protecting.index) : undefined;
  const openDetails = (index: number, symbol: string | null) => setDetails({ index, symbol, open: true });
  const protect = (view: SubaccountView) => (canEdit ? () => setProtecting({ index: view.index, open: true, opening: (protecting?.opening ?? 0) + 1 }) : null);
  const nothingShown = all.length === 0 && idle.length === 0;
  /** A panel or form whose account is no longer shown closes, so it cannot reopen by itself when the account returns. */
  if (details?.open && (nothingShown || !detailsView)) setDetails({ ...details, open: false });
  if (protecting?.open && (nothingShown || !protectView)) setProtecting({ ...protecting, open: false });

  function clearFilters() {
    setQuery("");
    setSide("all");
    onAccount(null);
  }

  if (nothingShown) {
    const none = state.subaccounts.length === 0;
    return (
      <section className="dash-section" aria-labelledby="positions-title">
        <EmptyState icon="pulse" heading="h2" titleId="positions-title" className="panel list-state" title={none ? "No Phoenix trader account yet" : "No open positions"}>
          {none
            ? "This wallet has not traded on Phoenix. Open a position on Phoenix or in Solflare, and it appears here."
            : "Your Phoenix accounts have no open position right now. Open one on Phoenix or in Solflare, and it appears here."}
        </EmptyState>
      </section>
    );
  }

  return (
    <section className="dash-section" aria-labelledby="positions-title">
      <h2 id="positions-title" className="visually-hidden">
        Positions
      </h2>
      <div className="positions-toolbar" role="group" aria-label="Find and sort positions">
        {all.length > 0 && (
          <>
            <label className="positions-search">
              <Icon name="search" size={18} />
              <span className="visually-hidden">Search positions</span>
              <input className="input" type="search" placeholder="Search a token or an account" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <div className="side-switch" role="group" aria-label="Side">
              {SIDES.map((option) => (
                <button key={option.value} type="button" aria-pressed={side === option.value} onClick={() => setSide(option.value)}>
                  {option.label}
                </button>
              ))}
            </div>
          </>
        )}
        {listed.length > 1 && <SelectMenu label="Account" value={selected === null ? "all" : String(selected)} options={accountOptions} onChange={(value) => onAccount(value === "all" ? null : Number(value))} />}
        {all.length > 0 && <SelectMenu label="Sort" value={sort} options={SORTS} onChange={setSort} align="end" />}
        {canEdit && (
          <button type="button" className="btn btn-small" onClick={onEditPolicy}>
            <Icon name="sliders" size={16} />
            <ButtonLabel>Rescue policy</ButtonLabel>
          </button>
        )}
      </div>
      {all.length === 0 && (
        <EmptyState icon="pulse" className="panel list-state" title="No open positions">
          Your Phoenix accounts have no open position right now. The limits below apply to the next position opened in each account.
        </EmptyState>
      )}
      {shown.length === 0 && shownIdle.length === 0 ? (
        <EmptyState
          icon="search"
          className="panel list-state list-state-filtered"
          title="No position matches"
          action={
            <button type="button" className="btn btn-small" onClick={clearFilters}>
              <Icon name="close" size={16} />
              <ButtonLabel>Clear filters</ButtonLabel>
            </button>
          }
        >
          None of the {plural(all.length, "position")} in this wallet matches the search, account and side you picked.
        </EmptyState>
      ) : (
        <ul className="gauge-cards" aria-label="Open positions">
          {shown.map(({ view, position, entryUsd, pnl }) => (
            <PositionCard
              key={`${view.index}-${position.assetId}`}
              view={view}
              position={position}
              entryUsd={entryUsd}
              pnl={pnl}
              phoenixLoading={phoenixLoading}
              logo={logos.get(position.symbol)}
              score={scoreOf(view)}
              onOpen={() => openDetails(view.index, position.symbol)}
              onProtect={protect(view)}
            />
          ))}
          {shownIdle.map((view) => (
            <IdleAccountCard key={view.index} view={view} onOpen={() => openDetails(view.index, null)} onProtect={protect(view)} />
          ))}
        </ul>
      )}
      {details && detailsView && (
        <PositionDetails
          open={details.open}
          onClose={() => setDetails({ ...details, open: false })}
          view={detailsView}
          phoenix={phoenixOf(detailsView)}
          phoenixLoading={phoenixLoading}
          position={detailsView.positions.find((position) => position.symbol === details.symbol) ?? null}
          level={scoreOf(detailsView).level}
          logo={details.symbol ? logos.get(details.symbol) : undefined}
          onProtect={protect(detailsView)}
        />
      )}
      {protecting && protectView && <ProtectDialog open={protecting.open} opening={protecting.opening} view={protectView} actions={actions} onClose={() => setProtecting({ ...protecting, open: false })} />}
    </section>
  );
}
