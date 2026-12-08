import { MISSING_VALUE, SCORE_LEVEL_TEXT, accountName, formatSignedUsd, formatUsd, formatUsdc, type ScoreLevel } from "@/lib/format";
import { protectionLine } from "@/lib/positions";
import { TERMS } from "@/lib/terms";
import type { PositionView, SubaccountView } from "@/lib/types";

import { ScoreSegments } from "./Gauges";
import { Icon, IconTile } from "./Icon";
import { MarketLogo, ProtectButton } from "./PositionParts";
import { SideTag } from "./SideTag";
import { SkeletonValue } from "./Skeleton";

type Score = { arm: number; trigger: number; level: ScoreLevel };

/** The account's protection along the bottom of a card, with the limit button for the owner. */
function Protection({ view, onProtect }: { view: SubaccountView; onProtect: (() => void) | null }) {
  const line = protectionLine(view);
  return (
    <div className="gauge-card-protection" data-tone={line.tone}>
      <Icon name={line.icon} size={16} weight="duotone" />
      <span>{line.text}</span>
      {onProtect && <ProtectButton view={view} onProtect={onProtect} />}
    </div>
  );
}

type Props = {
  view: SubaccountView;
  position: PositionView;
  entryUsd: number | null;
  pnl: number | null;
  /** Phoenix's account details are still on their way; entry and PnL show placeholders. */
  phoenixLoading: boolean;
  logo: string | undefined;
  score: Score;
  onOpen: () => void;
  onProtect: (() => void) | null;
};

/** One open position: market, side and unrealized PnL, its account's score on a lit-segment gauge with the arm, rescue and
liquidation scores, then entry, mark and liquidation price. The card body opens every detail in a side panel. */
export function PositionCard({ view, position, entryUsd, pnl, phoenixLoading, logo, score, onOpen, onProtect }: Props) {
  const side = position.baseUnits > 0 ? "long" : "short";
  const scoreText = view.risk.score === null ? "no collateral" : `score ${view.risk.score}, ${SCORE_LEVEL_TEXT[score.level]}`;
  /** A short name for the whole-card button; its figures stay on screen and in the details panel it opens. */
  const name = `${position.symbol} ${side}, ${accountName(view.index)}, ${scoreText}: show details`;
  return (
    <li className="gauge-card">
      <button type="button" className="gauge-card-body" aria-haspopup="dialog" aria-label={name} onClick={onOpen}>
        <span className="gauge-card-head">
          <MarketLogo symbol={position.symbol} src={logo} size={36} />
          <span className="gauge-card-name">
            <span>
              <strong>{position.symbol}</strong> <SideTag side={side} />
            </span>
            <span className="muted">{accountName(view.index)}</span>
          </span>
          <span className="gauge-card-pnl">
            {phoenixLoading ? <SkeletonValue /> : pnl === null ? MISSING_VALUE : <span className={pnl >= 0 ? "gain" : "loss"}>{formatSignedUsd(pnl)}</span>}
          </span>
        </span>
        <span className="gauge-card-score">
          <ScoreSegments score={view.risk.score} arm={score.arm} trigger={score.trigger} max={TERMS.liquidationScore} level={score.level} />
          <span className="gauge-card-marks">
            <span>
              <span>Arm</span>
              {score.arm}
            </span>
            <span>
              <span>Rescue</span>
              {score.trigger}
            </span>
            <span>
              <span>Liquidation</span>
              {TERMS.liquidationScore}
            </span>
          </span>
        </span>
        <span className="gauge-card-figures">
          <span>
            <small>Entry</small>
            {phoenixLoading ? <SkeletonValue /> : formatUsd(entryUsd)}
          </span>
          <span>
            <small>Mark</small>
            {formatUsd(position.markUsd)}
          </span>
          <span>
            <small>Est. liquidation</small>
            {position.liquidationNowUsd === null ? "None" : formatUsd(position.liquidationNowUsd)}
          </span>
        </span>
      </button>
      <Protection view={view} onProtect={onProtect} />
    </li>
  );
}

/** A protected account without a position: its limit still applies to the next position opened there. The body opens the account's details. */
export function IdleAccountCard({ view, onOpen, onProtect }: { view: SubaccountView; onOpen: () => void; onProtect: (() => void) | null }) {
  return (
    <li className="gauge-card gauge-card-idle">
      <button type="button" className="gauge-card-body" aria-haspopup="dialog" onClick={onOpen}>
        <span className="gauge-card-head">
          <IconTile name="shield" tone={view.protection === "on" ? "good" : "warn"} size={20} />
          <span className="gauge-card-name">
            <strong>{accountName(view.index)}</strong>
            <span className="muted">No open position</span>
          </span>
        </span>
        <span className="muted">{view.unit ? `The limit of ${formatUsdc(view.unit.cap)} applies to the next position opened in this account.` : null}</span>
        <span className="visually-hidden">Show account details</span>
      </button>
      <Protection view={view} onProtect={onProtect} />
    </li>
  );
}
