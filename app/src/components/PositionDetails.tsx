"use client";

import type { CSSProperties, ReactNode } from "react";

import { MISSING_VALUE, SCORE_LEVEL_TEXT, accountName, formatSignedUsd, formatUsd, formatUsdc, type ScoreLevel } from "@/lib/format";
import type { PhoenixAccount, RiskTier } from "@/lib/phoenixApi";
import { unrealized } from "@/lib/positions";
import { TERMS } from "@/lib/terms";
import type { PositionView, SubaccountView } from "@/lib/types";

import { Dialog } from "./Dialog";
import { Icon, IconTile } from "./Icon";
import { Notice } from "./Notice";
import { StatTile, StatTiles } from "./PageHero";
import { MarketLogo, ProtectButton } from "./PositionParts";
import { SideTag } from "./SideTag";
import { SkeletonValue } from "./Skeleton";

const TIER_LABEL: Record<RiskTier, string> = { safe: "Safe", atRisk: "At risk", cancellable: "Orders cancellable", liquidatable: "Liquidatable", backstopLiquidatable: "Backstop", highRisk: "High risk" };

function Row({ label, children, tone }: { label: string; children: ReactNode; tone?: "gain" | "loss" }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={tone}>{children}</dd>
    </div>
  );
}

type RailStop = { kind: "liq" | "best" | "entry" | "mark"; label: string; price: number };

/** The position's prices on one track from danger (Phoenix's liquidation) to safety, with a key under it; Unliq's best liquidation
price is marked when it is known, and the stretch it adds is hatched green. */
function PriceRail({ side, stops }: { side: "long" | "short"; stops: RailStop[] }) {
  if (stops.length < 2) return null;
  const prices = stops.map((stop) => stop.price);
  const low = Math.min(...prices);
  const span = Math.max(...prices) - low || 1;
  /** Longs are liquidated as the price falls and shorts as it rises, so danger is always on the left. */
  const at = (price: number) => ((side === "long" ? price - low : low + span - price) / span) * 88 + 6;
  const liq = stops.find((stop) => stop.kind === "liq");
  const best = stops.find((stop) => stop.kind === "best");
  return (
    <div className="price-rail">
      <div className="price-rail-track" role="img" aria-label={stops.map((stop) => `${stop.label} ${formatUsd(stop.price)}`).join(", ")}>
        {liq && best && <span className="price-rail-cover" style={{ "--from": `${Math.min(at(liq.price), at(best.price))}%`, "--to": `${Math.max(at(liq.price), at(best.price))}%` } as CSSProperties} />}
        {stops.map((stop) => (
          <i key={stop.kind} data-kind={stop.kind} style={{ "--at": `${at(stop.price)}%` } as CSSProperties} />
        ))}
      </div>
      <ul className="price-rail-key">
        {stops.map((stop) => (
          <li key={stop.kind} data-kind={stop.kind}>
            <span aria-hidden="true" />
            {stop.label}
            <b>{formatUsd(stop.price)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Props = {
  open: boolean;
  onClose: () => void;
  view: SubaccountView;
  phoenix?: PhoenixAccount;
  /** Phoenix's account details are still on their way; entry and PnL show placeholders. */
  phoenixLoading: boolean;
  /** The position that was clicked; null shows the account alone. */
  position: PositionView | null;
  level: ScoreLevel;
  /** Phoenix's logo for the position's market, when it lists one. */
  logo?: string;
  /** Opens the limit form for this account; null when the viewer cannot change it. */
  onProtect: (() => void) | null;
};

/** Side panel with everything about one position and the Phoenix account that holds it: a hero with the account score and PnL, the
prices on a rail, the main figures as colour tiles, then orders, margin, score and protection in sections. */
export function PositionDetails({ open, onClose, view, phoenix, phoenixLoading, position, level, logo, onProtect }: Props) {
  const live = position ? phoenix?.positions.find((candidate) => candidate.symbol === position.symbol) : undefined;
  const pnl = position ? unrealized(position, live?.entryUsd) : null;
  const side = position && position.baseUnits > 0 ? "long" : "short";
  const title = position ? `${position.symbol} ${side}` : accountName(view.index);
  const cross = view.index === 0;
  /** With several positions in one account, a single position's with-Unliq price is not meaningful. */
  const single = view.positions.length === 1;
  /** An account with no position cannot be liquidated, so its score (∞ when it holds no collateral) and score band are not shown. */
  const empty = view.positions.length === 0;
  const scoreText = empty ? MISSING_VALUE : view.risk.score === null ? "∞" : view.risk.score.toString();
  const stops: RailStop[] = position
    ? [
        ...(position.liquidationNowUsd !== null ? [{ kind: "liq" as const, label: "Phoenix liquidation", price: position.liquidationNowUsd }] : []),
        ...(view.unit && single && position.liquidationBestUsd !== null ? [{ kind: "best" as const, label: "With Unliq, best", price: position.liquidationBestUsd }] : []),
        ...(live && live.entryUsd !== null ? [{ kind: "entry" as const, label: "Entry", price: live.entryUsd }] : []),
        ...(position.markUsd !== null ? [{ kind: "mark" as const, label: "Mark", price: position.markUsd }] : []),
      ]
    : [];

  const header = position ? (
    <div className="details-title">
      <MarketLogo symbol={position.symbol} src={logo} size={40} />
      <div>
        <h2>
          {position.symbol} <SideTag side={side} />
        </h2>
        <p className="muted">{accountName(view.index)}</p>
      </div>
    </div>
  ) : (
    <div className="details-title">
      <IconTile name="wallet" tone="info" size={22} />
      <div>
        <h2>{accountName(view.index)}</h2>
        <p className="muted">No open position</p>
      </div>
    </div>
  );

  return (
    <Dialog open={open} title={title} onClose={onClose} variant="drawer" className="details-drawer" header={header}>
      <div className="details">
        <div className="details-hero">
          <div className="details-hero-score">
            <small>Account score</small>
            <b>{scoreText}</b>
            {empty ? (
              <span className="score-level">No position</span>
            ) : (
              <span className="score-level" data-level={level}>
                {SCORE_LEVEL_TEXT[level]}
              </span>
            )}
          </div>
          {position && (
            <div className="details-hero-pnl">
              <small>Unrealized PnL</small>
              <span className="page-hero-pnl" data-tone={pnl === null ? undefined : pnl >= 0 ? "good" : "bad"}>
                {phoenixLoading ? <SkeletonValue /> : pnl === null ? MISSING_VALUE : formatSignedUsd(pnl)}
              </span>
            </div>
          )}
        </div>

        {position && (
          <>
            <PriceRail side={side} stops={stops} />
            <StatTiles label="Position figures">
              <StatTile hue="orange" icon="layers" label="Size" value={Math.abs(position.baseUnits).toLocaleString("en-US", { maximumFractionDigits: 6 })} />
              <StatTile hue="blue" icon="coins" label="Value" value={formatUsd(Math.abs(position.positionValueUsd))} />
              <StatTile hue="amber" icon="history" label="Entry" value={phoenixLoading ? <SkeletonValue /> : formatUsd(live?.entryUsd)} />
              <StatTile hue="teal" icon="pulse" label="Mark" value={formatUsd(position.markUsd)} />
            </StatTiles>

            <section className="details-section" aria-label="Position">
              <h3 className="with-icon">
                <IconTile name="chart" tone="info" size={16} />
                Position
              </h3>
              <dl className="details-list">
                <Row label="Account">{accountName(view.index)}</Row>
                {pnl !== null && (
                  <Row label="Unrealized PnL" tone={pnl >= 0 ? "gain" : "loss"}>
                    {formatSignedUsd(pnl)}
                  </Row>
                )}
                {live && <Row label="Stop-loss">{live.stopLossesUsd.length ? live.stopLossesUsd.map((price) => formatUsd(price)).join(", ") : "None"}</Row>}
                {live && <Row label="Take-profit">{live.takeProfitsUsd.length ? live.takeProfitsUsd.map((price) => formatUsd(price)).join(", ") : "None"}</Row>}
              </dl>
            </section>

            <section className="details-section" aria-label="Liquidation price">
              <h3 className="with-icon">
                <IconTile name="warning" tone="warn" size={16} />
                Liquidation price
              </h3>
              <dl className="details-list">
                <Row label="Now, on Phoenix">{position.liquidationNowUsd === null ? "None" : formatUsd(position.liquidationNowUsd)}</Row>
                {view.unit && position.liquidationBestUsd !== null && <Row label="With Unliq (best)">{formatUsd(position.liquidationBestUsd)}</Row>}
                {view.unit && position.liquidationGuaranteedUsd !== null && <Row label="With Unliq (guaranteed)">{formatUsd(position.liquidationGuaranteedUsd)}</Row>}
              </dl>
              {view.unit && !single && <p className="muted">Several positions share this account, so the with-Unliq prices are not shown. A rescue still uses Phoenix&apos;s live margin.</p>}
              {view.protection === "on" && view.positions.every((held) => held.afterHours) && (
                <Notice tone="warn">
                  This market is closed for the session, so the weekend lock applies. It covers a reopening price up to the market&apos;s band edge
                  plus {TERMS.lockBandMargin}; a reopening gap beyond that is not covered.
                </Notice>
              )}
            </section>
          </>
        )}

        <section className="details-section" aria-label="Account">
          <h3 className="with-icon">
            <IconTile name="wallet" tone="info" size={16} />
            {accountName(view.index)}
          </h3>
          <p className="muted">
            {cross
              ? "Your cross account shares one pool of collateral across all its positions, so a loss on one position uses margin the others rely on."
              : "An isolated account has its own collateral, so a loss or liquidation here cannot touch positions in your other accounts."}
          </p>
          <dl className="details-list">
            <Row label="Account score">
              {empty ? (
                scoreText
              ) : (
                <span className="score-pill" data-level={level}>
                  {scoreText}
                </span>
              )}
            </Row>
            {phoenix?.riskTier && <Row label="Phoenix risk tier">{TIER_LABEL[phoenix.riskTier]}</Row>}
            {phoenix && <Row label="Collateral">{formatUsd(phoenix.collateralUsd)}</Row>}
            {phoenix && phoenix.withdrawableUsd !== null && <Row label="Withdrawable">{formatUsd(phoenix.withdrawableUsd)}</Row>}
            {phoenix && <Row label="Open orders">{phoenix.openOrders}</Row>}
          </dl>
          <p className="muted">
            The score is for the whole account, not for one token: maintenance margin ÷ effective collateral × {TERMS.liquidationScore}. Phoenix
            liquidates the account at {TERMS.liquidationScore}.
          </p>
        </section>

        <section className="details-section" aria-label="Protection">
          <h3 className="with-icon">
            <IconTile name="shield" tone={view.protection === "on" ? "good" : view.protection === "paused" ? "warn" : "bad"} size={16} />
            Unliq protection
          </h3>
          {view.protection === "paused" && (
            <p className="details-unprotected" data-tone="warn">
              <Icon name="warning" size={18} weight="duotone" />
              Paused: the Phoenix permission is revoked, expired, used up or missing a right, so the reserve cannot rescue this account. Renew it on the Phoenix permission page.
            </p>
          )}
          {view.unit ? (
            <dl className="details-list">
              <Row label="Limit">{formatUsdc(view.unit.cap)}</Row>
              <Row label="Reserved (pin)">{formatUsdc(view.unit.pin)}</Row>
              <Row label="Drawn now">{formatUsdc(view.unit.drawn)}</Row>
              <Row label="Can draw now (best / guaranteed)">{view.draws ? `${formatUsdc(view.draws.best)} / ${formatUsdc(view.draws.guaranteed)}` : MISSING_VALUE}</Row>
            </dl>
          ) : (
            <p className="details-unprotected">
              <Icon name="warning" size={18} weight="duotone" />
              This account has no limit, so the reserve cannot rescue it.
            </p>
          )}
          {onProtect && <ProtectButton view={view} onProtect={onProtect} />}
        </section>
      </div>
    </Dialog>
  );
}
