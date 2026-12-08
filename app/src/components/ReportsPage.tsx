"use client";

import { HISTORY_MAX_SIGNATURES, stormActive, weeklyLosses } from "@unliq/client";
import { useState, type CSSProperties } from "react";

import { saveFile } from "@/lib/csv";
import { publicConfig } from "@/lib/env";
import { MISSING_VALUE, formatDate, formatUsdc } from "@/lib/format";
import type { AppState } from "@/lib/types";
import { useWeeklyReport } from "@/lib/useAppApi";

import { ButtonLabel } from "./ButtonParts";
import { EmptyState } from "./EmptyState";
import { Ring } from "./Gauges";
import { Icon } from "./Icon";
import { Notice } from "./Notice";
import { PageHero, StatTile, StatTiles } from "./PageHero";
import { SkeletonValue } from "./Skeleton";

/** Times a busy export (HTTP 503) is asked for again; after a read deadline, the retry joins the server's read still running. */
const EXPORT_BUSY_RETRIES = 2;
const EXPORT_RETRY_FALLBACK_SECS = 15;
const DOWNLOAD_FAILED_TEXT = "The history couldn't be downloaded right now. Try again in a moment.";

/** Saves the export route's CSV through a blob, so a partial history can be reported next to the button. */
async function downloadHistory(owner: string): Promise<{ complete: boolean }> {
  let response = await fetch(`/api/export?owner=${owner}`, { cache: "no-store" });
  for (let retry = 0; response.status === 503 && retry < EXPORT_BUSY_RETRIES; retry++) {
    const waitSecs = Number(response.headers.get("retry-after")) || EXPORT_RETRY_FALLBACK_SECS;
    await new Promise((resolve) => setTimeout(resolve, waitSecs * 1_000));
    response = await fetch(`/api/export?owner=${owner}`, { cache: "no-store" });
  }
  /** A busy or failed read (502, 503) has its own sentence here, since the server's says the page retries, which a download does not. */
  if (response.status === 502 || response.status === 503) throw new Error(DOWNLOAD_FAILED_TEXT);
  if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `The history export answered HTTP ${response.status}.`);
  saveFile(`unliq-history-${owner.slice(0, 6)}.csv`, await response.blob());
  return { complete: response.headers.get("x-history-complete") === "true" };
}

/** The last seven days of rescues with the weekly loss limit and the history download, or Telegram alerts before a reserve exists. */
export function ReportsPage({ state }: { state: AppState }) {
  const ledger = state.ledger;
  const report = useWeeklyReport(ledger ? state.owner : null);
  const [download, setDownload] = useState<"idle" | "pending" | "done" | "partial" | "error">("idle");
  const [downloadError, setDownloadError] = useState("");
  const alertsUrl = publicConfig.telegramBot ? `https://t.me/${publicConfig.telegramBot}?start=${state.owner}` : null;
  if (!ledger && !alertsUrl) {
    return (
      <section className="dash-section" aria-labelledby="report-title">
        <EmptyState icon="gauge" heading="h2" titleId="report-title" className="panel list-state" title="No report yet">
          The weekly report and the history download start once you attach a reserve on the Reserve page.
        </EmptyState>
      </section>
    );
  }

  /** Money in positions plus money that did not come back this week; it can exceed a limit the owner lowered. */
  const inUse = ledger && ledger.weeklyLimit > 0n ? ledger.drawnTotal + weeklyLosses(ledger, state.nowSecs) : null;
  const week = report.data?.report;

  async function exportHistory() {
    setDownload("pending");
    try {
      const { complete } = await downloadHistory(state.owner);
      setDownload(complete ? "done" : "partial");
    } catch (error) {
      /** A `TypeError` is the browser failing to reach the server; any other message is already worded for the page. */
      setDownloadError(error instanceof TypeError ? DOWNLOAD_FAILED_TEXT : (error as Error).message);
      setDownload("error");
    }
  }

  const actionButtons = (
    <div className="page-hero-actions">
      {ledger && (
        <button type="button" className="btn btn-primary" onClick={() => void exportHistory()} disabled={download === "pending"}>
          <Icon name="download" size={18} />
          <ButtonLabel>{download === "pending" ? "Preparing the file…" : "Download history (CSV)"}</ButtonLabel>
        </button>
      )}
      {alertsUrl && (
        <a className={ledger ? "btn" : "btn btn-primary"} href={alertsUrl} target="_blank" rel="noreferrer">
          <Icon name="telegram" size={18} />
          <ButtonLabel>Get alerts on Telegram</ButtonLabel>
        </a>
      )}
    </div>
  );
  const downloadStatus = (
    <div role="status" aria-live="polite">
      {download === "done" && <p className="muted">Your full Unliq history was saved as a CSV file, with times in UTC and amounts in USDC.</p>}
      {download === "partial" && <p className="muted">The CSV holds your newest {HISTORY_MAX_SIGNATURES.toLocaleString("en-US")} transactions; older history was left out.</p>}
      {download === "error" && <Notice tone="error">{downloadError}</Notice>}
    </div>
  );

  if (!ledger) {
    return (
      <div className="dash-section">
        <PageHero titleId="report-title" label="Liquidation alerts" value="Telegram">
          <p className="page-hero-note">Telegram can message you when one of this wallet&apos;s Phoenix positions gets close to liquidation, with or without an Unliq reserve.</p>
          {actionButtons}
        </PageHero>
      </div>
    );
  }

  /** Share of this week's rescue money that came back; null when there was no rescue. */
  const cameBack = week && week.rescued > 0n ? Number(week.returned) / Number(week.rescued) : null;
  const limitShare = inUse !== null ? Number(inUse) / Number(ledger.weeklyLimit) : null;

  return (
    <div className="dash-section">
      <PageHero
        titleId="report-title"
        label="Last 7 days"
        value={week ? `${week.rescues} rescue${week.rescues === 1 ? "" : "s"} · ${formatUsdc(week.rescued)}` : report.isLoading ? <SkeletonValue /> : MISSING_VALUE}
        aside={cameBack !== null ? <Ring fraction={cameBack} figure={`${Math.round(cameBack * 100)}%`} caption="came back" /> : null}
      >
        <p className="page-hero-note">
          Weekly loss limit in use: <b>{inUse === null ? "Off" : `${formatUsdc(inUse)} of ${formatUsdc(ledger.weeklyLimit)}`}</b>
        </p>
        {limitShare !== null && (
          <div className="hero-meter" role="img" aria-label={`${Math.round(limitShare * 100)}% of the weekly loss limit in use`}>
            <span style={{ "--share": `${Math.min(100, limitShare * 100)}%` } as CSSProperties} data-tone={limitShare > 0.75 ? "bad" : limitShare > 0.5 ? "warn" : "good"} />
          </div>
        )}
        {actionButtons}
      </PageHero>
      {report.error && !report.data && <Notice tone="error">This week&apos;s report couldn&apos;t be read right now. The page tries again on its own.</Notice>}
      {report.data && !report.data.complete && <p className="muted">This wallet had more transactions this week than one report reads, so the oldest are left out.</p>}
      <StatTiles label="This week">
        <StatTile
          hue="orange"
          icon="bolt"
          label="Storm Mode"
          value={ledger.stormStartTs === 0n ? "No event marked" : stormActive(ledger, state.nowSecs) ? "Ready now" : BigInt(state.nowSecs) >= ledger.stormEndTs ? "Event ended" : "Event marked"}
          note={ledger.stormStartTs === 0n ? "Mark one in the rescue policy" : `${formatDate(ledger.stormStartTs)} to ${formatDate(ledger.stormEndTs)}`}
        />
        {(week || report.isLoading) && (
          <>
            <StatTile hue="blue" icon="undo" label="Returned to your cross account" value={week ? formatUsdc(week.returned) : <SkeletonValue />} />
            <StatTile hue="amber" icon="fire" label="Did not come back" value={week ? formatUsdc(week.lost) : <SkeletonValue />} />
            <StatTile hue="teal" icon="handCoins" label="Fees and keeper tips" value={week ? formatUsdc(week.fees + week.keeperTips) : <SkeletonValue />} />
            <StatTile hue="orange" icon="lock" label="Weekend locks" value={week ? `${week.locks} lock${week.locks === 1 ? "" : "s"}` : <SkeletonValue />} note={week ? formatUsdc(week.locked) : undefined} />
          </>
        )}
      </StatTiles>
      {downloadStatus}
    </div>
  );
}
