import type { ReactNode } from "react";

import { Icon } from "./Icon";

/** A direction: a trend arrow and Long or Short (or `label`, such as Buy or Sell for a trade), in green or red; `children` adds
detail such as leverage. */
export function SideTag({ side, label, className = "side-tag", children }: { side: "long" | "short"; label?: string; className?: string; children?: ReactNode }) {
  return (
    <span className={className} data-side={side}>
      <Icon name={side === "long" ? "trendUp" : "trendDown"} size={13} weight="bold" />
      {label ?? (side === "long" ? "Long" : "Short")}
      {children}
    </span>
  );
}
