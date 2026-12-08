"use client";

import { DEFAULT_POLICY, effectiveTrigger } from "@unliq/client";

import type { AccountCheck } from "@/lib/accountChecks";
import { MISSING_VALUE, SCORE_LEVEL_TEXT, accountName, formatDay, formatSignedUsd, formatUsd, formatUsdc, scoreLevel } from "@/lib/format";
import type { PhoenixTraderState } from "@/lib/phoenixApi";
import { TERMS } from "@/lib/terms";
import type { AppState } from "@/lib/types";
import { usePhoenixHistory } from "@/lib/usePhoenix";

import { describeUnliqEvent } from "./ActivityLog";
import { ButtonLabel, RetryButton } from "./ButtonParts";
import type { DashboardView } from "./DashboardNav";
import { EmptyState } from "./EmptyState";
import { Ring, ScoreSegments } from "./Gauges";
import { Icon, IconTile, type IconName, type IconTone } from "./Icon";
import { Notice } from "./Notice";
import { PageHero, StatTile, StatTiles } from "./PageHero";
import { PositionGrid } from "./PositionGrid";
import { SkeletonBar, SkeletonValue } from "./Skeleton";

type Props = {
  state: AppState;
  phoenix: PhoenixTraderState | undefined;
  /** Phoenix's account details are still on their way; figures that need them show placeholders. */
  phoenixLoading: boolean;
  checks: readonly AccountCheck[];
  /** Ids of the checks the trader hid with ✕; the next one takes the banner's place. */
  dismissedChecks: readonly string[];
  onDismissCheck: (id: string) => void;
  /** Phoenix's logo for each market symbol, when it lists one. */
  logos: ReadonlyMap<string, string>;
  onView: (view: DashboardView) => void;
  /** Whether the connected wallet owns the wallet on screen (it can edit the rescue policy). */
  isOwner: boolean;
  onEditPolicy: () => void;
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Most items the Recent activity list holds; it scrolls inside a fixed height. */
const RECENT_LIMIT = 20;
/** Newest trades and funding payments read for the Overview; the Activity page reads Phoenix's full pages. */
const OVERVIEW_HISTORY_ROWS = 50;
/** Placeholder rows in Recent activity and Funding payments while Phoenix's history loads. */
const PLACEHOLDER_ROWS = [0, 1, 2, 3, 4];

/** Where a check's button leads and what it says, by the kind of check. */
function checkAction(check: AccountCheck): { label: string; view: DashboardView } {
  if (check.id === "attach") return { label: "Attach Unliq", view: "reserve" };
  if (check.id.startsWith("grant")) return { label: "Renew", view: "permission" };
  if (check.id === "jupiter") return { label: "Review", view: "reserve" };
  if (check.id.startsWith("unprotected")) return { label: "Protect", view: "positions" };
  return { label: "Review", view: "positions" };
}

/** The dashboard's first page: the most urgent check, the account value, four key figures, the protection ring and the riskiest
account's score gauge, the positions as cards, recent activity and funding payments. The Phoenix permission has its own page. */
export function OverviewPage({ state, phoenix, phoenixLoading, checks, dismissedChecks, onDismissCheck, logos, onView, isOwner, onEditPolicy }: Props) {
  const held = state.subaccounts.filter((view) => view.positions.length > 0);
  const positionCount = held.reduce((total, view) => total + view.positions.length, 0);
  const protectedCount = held.filter((view) => view.protection === "on").length;
  const pausedCount = held.filter((view) => view.protection === "paused").length;
  const equity = phoenix && phoenix.accounts.length > 0 ? phoenix.accounts.reduce((total, account) => total + (account.equityUsd ?? account.collateralUsd), 0) : null;
  const unrealizedTotal = phoenix?.accounts.reduce((total, account) => total + (account.unrealizedPnlUsd ?? 0), 0) ?? null;
  const policy = state.ledger ?? DEFAULT_POLICY;
  /** A null score (no positive collateral) is the most dangerous state, so it ranks above every number. */
  const riskiest = [...held].sort((a, b) => (b.risk.score === null ? Infinity : Number(b.risk.score)) - (a.risk.score === null ? Infinity : Number(a.risk.score)))[0];
  const riskiestTrigger = riskiest ? Number(effectiveTrigger(policy, riskiest.risk.maintenance, riskiest.risk.cancelMargin)) : null;
  const riskiestLevel = riskiest && riskiestTrigger !== null ? scoreLevel(riskiest.risk.score, policy.armScore, riskiestTrigger) : null;

  const trades = usePhoenixHistory("trades", state.owner, null, OVERVIEW_HISTORY_ROWS);
  const funding = usePhoenixHistory("funding", state.owner, null, OVERVIEW_HISTORY_ROWS);
  const tradeRows = trades.rows;
  const fundingRows = funding.rows;
  /** Funding has arrived, or failed to; until then the card shows its table with placeholder rows. */
  const fundingRead = funding.loaded || funding.error !== undefined;
  const banner = checks.find((check) => check.tone !== "info" && !dismissedChecks.includes(check.id)) ?? null;

  type RecentItem = { key: string; time: number; title: string; detail: string | null; tag: string; icon: IconName; tone: IconTone };
  const recent: RecentItem[] = [
    ...state.events.slice(0, RECENT_LIMIT).map((record, index): RecentItem => ({ key: `u-${record.signature}-${index}`, time: record.blockTime === null ? Date.now() : record.blockTime * 1000, title: describeUnliqEvent(record.event), detail: null, tag: "Unliq", icon: "shield", tone: "good" })),
    ...tradeRows.slice(0, RECENT_LIMIT).map((row): RecentItem => (row.tone === "bad" ? { key: row.id, time: row.time, title: row.title, detail: row.detail, tag: "Liquidated", icon: "fire", tone: "bad" } : { key: row.id, time: row.time, title: row.title, detail: row.detail, tag: "Trade", icon: "swap", tone: "info" })),
  ]
    .sort((a, b) => b.time - a.time)
    .slice(0, RECENT_LIMIT);
  const days = new Map<string, RecentItem[]>();
  for (const item of recent) days.set(formatDay(item.time), [...(days.get(formatDay(item.time)) ?? []), item]);

  return (
    <>
      {banner && (
        <section className="ov-banner" data-tone={banner.tone} aria-label="Most urgent check">
          <IconTile name={banner.tone === "bad" ? "danger" : "warning"} tone={banner.tone} size={22} />
          <div>
            <h2>{banner.title}</h2>
            <p>{banner.body}</p>
          </div>
          <button type="button" className="btn btn-small btn-primary" onClick={() => onView(checkAction(banner).view)}>
            <ButtonLabel>{checkAction(banner).label}</ButtonLabel>
          </button>
          <button type="button" className="ov-banner-close" aria-label="Hide this check" onClick={() => onDismissCheck(banner.id)}>
            <Icon name="close" size={18} />
          </button>
        </section>
      )}

      <PageHero titleId="ov-value-title" label="Account value" value={phoenixLoading ? <SkeletonValue /> : equity === null ? MISSING_VALUE : formatUsd(equity)}>
        <p className="page-hero-note">
          {positionCount === 0 ? (
            "No open positions on Phoenix."
          ) : (
            <>
              {unrealizedTotal !== null && (
                <>
                  <span className="page-hero-pnl" data-tone={unrealizedTotal >= 0 ? "good" : "bad"}>
                    {formatSignedUsd(unrealizedTotal)}
                  </span>{" "}
                  unrealized across{" "}
                </>
              )}
              {positionCount} open position{positionCount === 1 ? "" : "s"} in {held.length} account{held.length === 1 ? "" : "s"}
            </>
          )}
        </p>
        <div className="page-hero-actions">
          <button type="button" className="btn btn-small btn-primary" onClick={() => onView("positions")}>
            <Icon name="pulse" size={16} />
            <ButtonLabel>View positions</ButtonLabel>
          </button>
          {isOwner && state.ledger ? (
            <button type="button" className="btn btn-small" onClick={onEditPolicy}>
              <Icon name="sliders" size={16} />
              <ButtonLabel>Rescue policy</ButtonLabel>
            </button>
          ) : (
            <button type="button" className="btn btn-small" onClick={() => onView("reserve")}>
              <Icon name="coins" size={16} />
              <ButtonLabel>{state.ledger || !isOwner ? "Reserve" : "Attach Unliq"}</ButtonLabel>
            </button>
          )}
        </div>
      </PageHero>

      <StatTiles label="Key figures">
        <StatTile hue="orange" icon="coins" label="Reserve" value={state.ledger ? formatUsdc(state.reserve.value) : "Not attached"} note={state.ledger ? `${formatUsdc(state.reserve.lend)} earning in Jupiter Lend` : isOwner ? "Attach Unliq on the Reserve page" : "This wallet has no Unliq reserve"} />
        <StatTile hue="blue" icon="shield" label="Protected accounts" value={held.length ? `${protectedCount} of ${held.length}` : MISSING_VALUE} note={held.length ? (pausedCount > 0 ? `${pausedCount} paused: Phoenix permission is off` : `${held.length - protectedCount} without a limit`) : "No account with positions yet"} />
        <StatTile hue="amber" icon="gauge" label="Riskiest account" value={riskiest ? (riskiest.risk.score?.toString() ?? "∞") : MISSING_VALUE} note={riskiest && riskiestLevel ? `${accountName(riskiest.index)} · ${capitalize(SCORE_LEVEL_TEXT[riskiestLevel])}` : "No open position yet"} />
        <StatTile hue="teal" icon="lifebuoy" label="Rescues so far" value={state.ledger ? state.ledger.rescues.toString() : "0"} note={state.ledger && state.ledger.rescues > 0n ? `${formatUsdc(state.ledger.savedTotal)} moved in by rescues` : "None yet"} />
      </StatTiles>

      <div className="ov-grid">
        <div className="ov-col">
          <section className="panel" aria-labelledby="ov-score-title">
            <h2 id="ov-score-title" className="ov-heading">
              <IconTile name="gauge" tone="info" size={16} />
              Score and protection
            </h2>
            <div className="ov-score-boxes">
              <div className="ov-score-box">
                {held.length > 0 ? (
                  <>
                    <Ring tone="good" fraction={protectedCount / held.length} figure={`${Math.round((protectedCount / held.length) * 100)}%`} caption="protected" />
                    <p>Accounts with a limit Unliq can act on</p>
                  </>
                ) : (
                  <EmptyState icon="shield" title="No account to protect yet">
                    The share of accounts with an Unliq limit appears here.
                  </EmptyState>
                )}
              </div>
              <div className="ov-score-box">
                {riskiest && riskiestTrigger !== null && riskiestLevel ? (
                  <>
                    <ScoreSegments score={riskiest.risk.score} arm={policy.armScore} trigger={riskiestTrigger} max={TERMS.liquidationScore} level={riskiestLevel} />
                    <p>
                      {accountName(riskiest.index)} · {riskiest.protection === "on" ? `Unliq rescues at ${riskiestTrigger}, ` : ""}Phoenix liquidates at {TERMS.liquidationScore}
                    </p>
                  </>
                ) : (
                  <EmptyState icon="gauge" title="No open position yet">
                    The account closest to liquidation appears here.
                  </EmptyState>
                )}
              </div>
            </div>
          </section>

          <section className="panel ov-table-card" aria-labelledby="ov-positions-title">
            <div className="panel-head">
              <h2 id="ov-positions-title" className="ov-heading">
                <IconTile name="pulse" tone="info" size={16} />
                Open positions
              </h2>
              {held.length > 0 && (
                <button type="button" className="btn btn-small" onClick={() => onView("positions")}>
                  <Icon name="sliders" size={16} />
                  <ButtonLabel>Filter and sort</ButtonLabel>
                </button>
              )}
            </div>
            {held.length === 0 ? (
              <EmptyState icon="pulse" className="ov-empty" title="No open positions">
                This wallet has no open Phoenix position. Open one on Phoenix or in Solflare, and it appears here.
              </EmptyState>
            ) : (
              <PositionGrid held={held} phoenix={phoenix} phoenixLoading={phoenixLoading} logos={logos} />
            )}
          </section>
        </div>

        <div className="ov-col">
          <section className="panel ov-list-card" aria-labelledby="ov-recent-title">
            <div className="panel-head">
              <h2 id="ov-recent-title" className="ov-heading">
                <IconTile name="history" tone="info" size={16} />
                Recent activity
              </h2>
              <button type="button" className="btn btn-small" aria-label="All activity" onClick={() => onView("activity")}>
                <ButtonLabel>All</ButtonLabel>
              </button>
            </div>
            {!trades.loaded && !trades.error ? (
              <div className="ov-scroll" role="status" aria-label="Loading recent activity">
                <div className="ov-day" aria-hidden="true">
                  <p className="ov-day-label">
                    <SkeletonBar />
                  </p>
                  <ul>
                    {PLACEHOLDER_ROWS.map((index) => (
                      <li key={index} className="ov-event">
                        <SkeletonBar shape="tile" />
                        <span className="ov-event-text">
                          <strong>
                            <SkeletonBar shape="text" />
                          </strong>
                          <span className="muted">
                            <SkeletonBar />
                          </span>
                        </span>
                        <span className="ov-tag">
                          <SkeletonBar />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : recent.length === 0 && trades.error ? (
              <EmptyState icon="history" className="ov-empty" title="Phoenix trades couldn't load" action={<RetryButton onRetry={trades.retry} />}>
                Phoenix didn&apos;t answer just now. Your trades appear here once it does.
              </EmptyState>
            ) : recent.length === 0 ? (
              <EmptyState icon="history" className="ov-empty" title="No activity yet">
                Your Phoenix trades and Unliq actions appear here, newest first.
              </EmptyState>
            ) : (
              <div className="ov-scroll scroll-area" tabIndex={0} role="region" aria-label="Recent activity, newest first">
                {trades.error && (
                  <Notice tone="warn">
                    Phoenix trades couldn&apos;t load just now, so some may be missing from this list. <RetryButton onRetry={trades.retry} />
                  </Notice>
                )}
                {[...days].map(([day, items]) => (
                  <div key={day} className="ov-day">
                    <p className="ov-day-label">{day}</p>
                    <ul>
                      {items.map((item) => (
                        <li key={item.key} className="ov-event">
                          <IconTile name={item.icon} tone={item.tone} size={16} />
                          <span className="ov-event-text">
                            <strong>{item.title}</strong>
                            {item.detail && <span className="muted">{item.detail}</span>}
                          </span>
                          <span className="ov-tag" data-tone={item.tone}>
                            {item.tag}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel ov-list-card" aria-labelledby="ov-funding-title">
            <h2 id="ov-funding-title" className="ov-heading">
              <IconTile name="percent" tone="info" size={16} />
              Funding payments
            </h2>
            {!funding.loaded && funding.error ? (
              <EmptyState icon="percent" className="ov-empty" title="Funding payments couldn't load" action={<RetryButton onRetry={funding.retry} />}>
                Phoenix didn&apos;t answer just now. Your funding payments appear here once it does.
              </EmptyState>
            ) : fundingRead && fundingRows.length === 0 ? (
              <EmptyState icon="percent" className="ov-empty" title="No funding payments yet">
                Funding paid or received on your positions appears here.
              </EmptyState>
            ) : (
              <div className="ov-scroll scroll-area" tabIndex={0} role="region" aria-label={fundingRead ? "Funding payments, newest first" : "Loading funding payments"} aria-busy={!fundingRead}>
                <table className="ov-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Market</th>
                      <th className="num">Paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!fundingRead &&
                      PLACEHOLDER_ROWS.map((index) => (
                        <tr key={index} aria-hidden="true">
                          <td data-label="Date">
                            <SkeletonBar />
                          </td>
                          <td data-label="Market">
                            <SkeletonBar shape="text" />
                          </td>
                          <td data-label="Paid" className="num">
                            <SkeletonBar />
                          </td>
                        </tr>
                      ))}
                    {fundingRows.map((row) => (
                      <tr key={row.id}>
                        <td data-label="Date">{formatDay(row.time)}</td>
                        <td data-label="Market">
                          {row.symbol}
                          {row.account !== null ? ` · ${accountName(row.account)}` : ""}
                        </td>
                        <td data-label="Paid" className="num">
                          {row.amount === null ? MISSING_VALUE : <span className={row.amount >= 0 ? "gain" : "loss"}>{formatSignedUsd(row.amount)}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
