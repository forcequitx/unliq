"use client";

import Link from "next/link";

import { accountName } from "@/lib/format";
import type { SubaccountView } from "@/lib/types";

import { Icon, type IconName } from "./Icon";
import { LogoMark } from "./LogoMark";

export type DashboardView = "overview" | "positions" | "activity" | "reserve" | "permission" | "reports";

/** Pages of the dashboard, grouped as the sidebar shows them; `short` is the phone tab bar's label. */
const VIEW_GROUPS: { title: string; views: { view: DashboardView; label: string; short: string; icon: IconName }[] }[] = [
  {
    title: "Monitor",
    views: [
      { view: "overview", label: "Overview", short: "Home", icon: "layers" },
      { view: "positions", label: "Positions", short: "Positions", icon: "pulse" },
      { view: "activity", label: "Activity", short: "Activity", icon: "history" },
    ],
  },
  {
    title: "Protection",
    views: [
      { view: "reserve", label: "Reserve", short: "Reserve", icon: "coins" },
      { view: "permission", label: "Phoenix permission", short: "Grant", icon: "shield" },
    ],
  },
  { title: "More", views: [{ view: "reports", label: "Alerts & reports", short: "Reports", icon: "gauge" }] },
];

export const VIEW_LABELS = Object.fromEntries(VIEW_GROUPS.flatMap((group) => group.views.map((item) => [item.view, item.label]))) as Record<DashboardView, string>;

type NavProps = {
  view: DashboardView;
  onView: (view: DashboardView, account?: number) => void;
  accounts: readonly SubaccountView[];
  counts: Partial<Record<DashboardView, number>>;
  /** Whether Phoenix's live feed is connected; null while no wallet is shown. */
  live: boolean | null;
};

/** The dashboard's left sidebar: pages in groups, the wallet's Phoenix accounts as a switcher, and the live-data status. */
export function DashboardSidebar({ view, onView, accounts, counts, live }: NavProps) {
  const held = accounts.filter((account) => account.positions.length > 0);
  return (
    <aside className="dash-side scroll-area" aria-label="Dashboard">
      <Link href="/" className="dash-brand" aria-label="Unliq home">
        <LogoMark size={30} />
        <span>Unliq</span>
      </Link>
      <nav className="dash-nav">
        {VIEW_GROUPS.map((group) => (
          <div key={group.title} className="dash-nav-group">
            <p className="dash-nav-title">{group.title}</p>
            {group.views.map((item) => (
              <button key={item.view} type="button" className="dash-nav-item" aria-current={view === item.view ? "page" : undefined} onClick={() => onView(item.view)}>
                <Icon name={item.icon} size={18} />
                <span>{item.label}</span>
                {counts[item.view] ? <span className="dash-nav-count">{counts[item.view]}</span> : null}
              </button>
            ))}
          </div>
        ))}
        {held.length > 0 && (
          <div className="dash-nav-group">
            <p className="dash-nav-title">
              Accounts <span className="dash-nav-title-count">{held.length}</span>
            </p>
            {held.map((account) => (
              <button key={account.index} type="button" className="dash-nav-account" onClick={() => onView("positions", account.index)}>
                <span className="dash-dot" data-tone={account.protection === "on" ? "good" : account.protection === "paused" ? "warn" : "bad"} aria-hidden="true" />
                <span>{accountName(account.index)}</span>
                <small>
                  {account.positions
                    .map((position) => position.symbol)
                    .slice(0, 3)
                    .join(" · ")}
                  {account.positions.length > 3 ? " …" : ""}
                  <span className="visually-hidden">{account.protection === "on" ? ", protected" : account.protection === "paused" ? ", protection paused" : ", not protected"}</span>
                </small>
              </button>
            ))}
          </div>
        )}
      </nav>
      {live !== null && (
        <p className="dash-live" data-live={live}>
          <span aria-hidden="true" />
          {live ? "Live from Phoenix" : "Refreshing every 30 seconds"}
        </p>
      )}
    </aside>
  );
}

/** On phones the sidebar becomes a tab bar fixed to the bottom of the screen, with every page in reach. */
export function DashboardTabBar({ view, onView }: Pick<NavProps, "view" | "onView">) {
  return (
    <nav className="dash-tabbar" aria-label="Dashboard">
      {VIEW_GROUPS.flatMap((group) => group.views).map((item) => (
        <button key={item.view} type="button" aria-current={view === item.view ? "page" : undefined} onClick={() => onView(item.view)}>
          <Icon name={item.icon} size={20} />
          <span>{item.short}</span>
        </button>
      ))}
    </nav>
  );
}
