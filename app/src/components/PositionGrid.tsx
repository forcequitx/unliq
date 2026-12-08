import { MISSING_VALUE, accountName, formatSignedUsd, formatUsd } from "@/lib/format";
import type { PhoenixTraderState } from "@/lib/phoenixApi";
import { POSITION_ORDER, protectionLine, unrealized } from "@/lib/positions";
import type { SubaccountView } from "@/lib/types";

import { Icon } from "./Icon";
import { MarketLogo } from "./PositionParts";
import { SideTag } from "./SideTag";
import { SkeletonValue } from "./Skeleton";

type Props = {
  /** Accounts that hold at least one position. */
  held: readonly SubaccountView[];
  phoenix: PhoenixTraderState | undefined;
  /** Phoenix's account details are still on their way; entry and PnL show placeholders. */
  phoenixLoading: boolean;
  /** Phoenix's logo for each market symbol, when it lists one. */
  logos: ReadonlyMap<string, string>;
};

/** Every open position as a card: market and side, unrealized PnL, size, entry, mark and liquidation price, and whether its
account is protected. Protected accounts come first, in the order of `POSITION_ORDER`. */
export function PositionGrid({ held, phoenix, phoenixLoading, logos }: Props) {
  const ordered = POSITION_ORDER.flatMap((match) => held.filter(match));
  return (
    <ul className="ov-position-grid" aria-label="Open positions">
      {ordered.flatMap((view) =>
        view.positions.map((position) => {
          const entry = phoenix?.accounts.find((account) => account.index === view.index)?.positions.find((candidate) => candidate.symbol === position.symbol)?.entryUsd;
          const pnl = unrealized(position, entry);
          const protection = protectionLine(view);
          const logo = logos.get(position.symbol);
          return (
            <li key={`${view.index}-${position.assetId}`} className="ov-position">
              <div className="ov-position-head">
                <MarketLogo symbol={position.symbol} src={logo} size={36} />
                <div className="ov-position-name">
                  <p>
                    <strong>{position.symbol}</strong> <SideTag side={position.baseUnits > 0 ? "long" : "short"} />
                  </p>
                  <p className="muted">{accountName(view.index)}</p>
                </div>
                <p className="ov-position-pnl">
                  <span className="visually-hidden">Unrealized PnL </span>
                  {phoenixLoading ? <SkeletonValue /> : pnl === null ? MISSING_VALUE : <span className={pnl >= 0 ? "gain" : "loss"}>{formatSignedUsd(pnl)}</span>}
                </p>
              </div>
              <dl className="ov-position-figures">
                <div>
                  <dt>Size</dt>
                  <dd>{Math.abs(position.baseUnits).toLocaleString("en-US", { maximumFractionDigits: 6 })}</dd>
                </div>
                <div>
                  <dt>Entry</dt>
                  <dd>{phoenixLoading ? <SkeletonValue /> : formatUsd(entry)}</dd>
                </div>
                <div>
                  <dt>Mark</dt>
                  <dd>{formatUsd(position.markUsd)}</dd>
                </div>
                <div>
                  <dt>Est. liquidation</dt>
                  <dd>{position.liquidationNowUsd === null ? "None" : formatUsd(position.liquidationNowUsd)}</dd>
                </div>
              </dl>
              <p className="ov-position-protection" data-tone={protection.tone}>
                <Icon name={protection.icon} size={16} weight="duotone" />
                {protection.text}
              </p>
            </li>
          );
        }),
      )}
    </ul>
  );
}
