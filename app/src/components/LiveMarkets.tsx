"use client";

import type { PhoenixMarketInfo } from "@unliq/client";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { useMarkets } from "@/lib/useAppApi";

import { RetryButton } from "./ButtonParts";

/** Seconds per market for one marquee loop, which keeps the speed near 80 px/s whatever the row length. */
const SECONDS_PER_MARKET = 2.4;
/** Placeholders per loading row: at 10rem each (pill and gap) they span 4,800 px, wider than any screen. */
const SKELETON_PILLS = 30;

function MarketPills({ markets }: { markets: PhoenixMarketInfo[] }) {
  return markets.map((market) => (
    <li key={market.assetId} className="logo-pill">
      {market.logoUri && <img className="market-logo" src={market.logoUri} alt="" width={22} height={22} loading="lazy" decoding="async" referrerPolicy="no-referrer" />}
      {market.symbol}
      <span className="market-mode">{market.isolatedOnly ? "isolated only" : "cross or isolated"}</span>
    </li>
  ));
}

/** One endlessly scrolling row: the list is drawn twice so the loop is seamless, and the second copy is hidden from assistive technology.
It animates only while on screen, and pauses on hover and while focused (a tap or Tab). */
function MarqueeRow({ markets, reverse, label }: { markets: PhoenixMarketInfo[]; reverse: boolean; label: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(false);

  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.some((entry) => entry.isIntersecting)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={row}
      className="marquee"
      role="group"
      aria-label={`${label}, paused while focused`}
      tabIndex={0}
      data-reverse={reverse}
      data-on-screen={onScreen}
      style={{ "--marquee-duration": `${markets.length * SECONDS_PER_MARKET}s` } as CSSProperties}
    >
      <div className="marquee-track">
        <ul className="marquee-group" aria-label={label}>
          <MarketPills markets={markets} />
        </ul>
        <ul className="marquee-group" aria-hidden="true">
          <MarketPills markets={markets} />
        </ul>
      </div>
    </div>
  );
}

/** Every Phoenix perp market Unliq can protect, with its margin mode, read live and shown as two rows moving in opposite directions. */
export function LiveMarketList() {
  const { data: markets, isLoading, mutate } = useMarkets();
  if (isLoading) {
    /** Two still rows of placeholders at the loaded rows' size, so the sections below do not move when the markets arrive. Each row
    is centred and longer than any screen, so it runs from edge to edge like the loaded rows. */
    return (
      <div className="marquee-stack" role="status" aria-label="Loading Phoenix markets">
        {[0, 1].map((row) => (
          <div key={row} className="marquee marquee-loading">
            <div className="marquee-track">
              <div className="marquee-group">
                {Array.from({ length: SKELETON_PILLS }, (_, index) => (
                  <span key={index} className="skeleton market-skeleton" />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }
  /** A failed refresh keeps the markets already shown; the notice appears only when none were ever read. */
  if (!markets) {
    return (
      <div className="state">
        <p className="muted">Phoenix markets could not be read right now. Try again in a moment.</p>
        <RetryButton onRetry={() => void mutate()} />
      </div>
    );
  }
  if (markets.perps.length === 0) {
    return <p className="state muted">Phoenix reports no perp markets at the moment.</p>;
  }
  const half = Math.ceil(markets.perps.length / 2);
  return (
    <div className="marquee-stack">
      <MarqueeRow markets={markets.perps.slice(0, half)} reverse={false} label={`Phoenix perp markets 1 to ${half}`} />
      {markets.perps.length > half && <MarqueeRow markets={markets.perps.slice(half)} reverse label={`Phoenix perp markets ${half + 1} to ${markets.perps.length}`} />}
    </div>
  );
}
