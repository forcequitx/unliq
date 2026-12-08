import type { ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

/** The four tile colours of the dashboard theme; each page spreads them over its figures. */
type TileHue = "orange" | "blue" | "amber" | "teal";

type HeroProps = {
  titleId: string;
  label: string;
  /** The page's headline figure or status. */
  value: ReactNode;
  /** Supporting text and actions under the figure. */
  children?: ReactNode;
  /** A gauge or ring beside the figure. */
  aside?: ReactNode;
};

/** A page's headline block: a label, one large figure, its details and actions, and an optional gauge beside it. */
export function PageHero({ titleId, label, value, children, aside }: HeroProps) {
  return (
    <section className="page-hero" aria-labelledby={titleId}>
      <div className="page-hero-main">
        <h2 id={titleId} className="page-hero-label">
          {label}
        </h2>
        <p className="page-hero-value">{value}</p>
        {children}
      </div>
      {aside && <div className="page-hero-aside">{aside}</div>}
    </section>
  );
}

/** A row of solid colour tiles, one figure each. */
export function StatTiles({ label, children }: { label: string; children: ReactNode }) {
  return (
    <dl className="stat-tiles" aria-label={label}>
      {children}
    </dl>
  );
}

export function StatTile({ hue, icon, label, value, note }: { hue: TileHue; icon: IconName; label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="stat-tile" data-hue={hue}>
      <dt>
        <span className="stat-tile-icon">
          <Icon name={icon} size={20} weight="duotone" />
        </span>
        {label}
      </dt>
      <dd className="stat-tile-value">{value}</dd>
      {note && <dd className="stat-tile-note">{note}</dd>}
    </div>
  );
}
