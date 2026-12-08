import type { SubaccountView } from "@/lib/types";

import { ButtonLabel } from "./ButtonParts";
import { Icon } from "./Icon";

/** A market's logo from Phoenix, or its first letter when Phoenix lists none. */
export function MarketLogo({ symbol, src, size }: { symbol: string; src: string | undefined; size: number }) {
  return src ? (
    <img className="market-logo" src={src} alt="" width={size} height={size} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
  ) : (
    <span className="market-logo market-letter" aria-hidden="true">
      {symbol.slice(0, 1)}
    </span>
  );
}

/** Sets or changes the account's limit; shown only to the wallet's owner once a reserve exists. */
export function ProtectButton({ view, onProtect }: { view: SubaccountView; onProtect: () => void }) {
  return (
    <button type="button" className={view.unit ? "btn btn-small" : "btn btn-small btn-primary"} onClick={onProtect}>
      <Icon name={view.unit ? "edit" : "shield"} size={16} />
      <ButtonLabel>{view.unit ? "Change limit" : "Protect with Unliq"}</ButtonLabel>
    </button>
  );
}
