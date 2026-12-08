"use client";

import { DEFAULT_POLICY, POLICY_BOUNDS } from "@unliq/client";
import { isAddress, type Address } from "@solana/kit";
import { useConnectedWallet, useReconnectingAccount } from "@solana/kit-plugin-wallet/react";
import { useClient } from "@solana/react";
import { useLenis } from "lenis/react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useSWRConfig } from "swr";

import { deriveAccountChecks } from "@/lib/accountChecks";
import type { AppClient } from "@/lib/solanaClient";
import { publicConfig } from "@/lib/env";
import { MAX_USDC_AMOUNT, atomsToUsdc, fromDateTimeInput, shortAddress, toDateTimeInput, usdcToAtoms } from "@/lib/format";
import { TERMS } from "@/lib/terms";
import { useHydrated } from "@/lib/useHydrated";
import { useUnliqActions } from "@/lib/useUnliqActions";
import { appStateKey, fetchAppState, useAppState, useMarkets, weeklyReportKey } from "@/lib/useAppApi";
import { phoenixStateKey, useMarketSessions, usePhoenixAccounts } from "@/lib/usePhoenix";

import { ActionFailure } from "./ActionFailure";
import { ActivityPage } from "./ActivityPage";
import { ActionButtonLabel, ButtonLabel, RetryButton } from "./ButtonParts";
import { DashboardSidebar, DashboardTabBar, VIEW_LABELS, type DashboardView } from "./DashboardNav";
import { Dialog } from "./Dialog";
import { AmountField, DateTimeField } from "./FormFields";
import { ActionToast } from "./ActionToast";
import { Icon, IconTile } from "./Icon";
import { NoWalletOverview } from "./NoWalletOverview";
import { Notice } from "./Notice";
import { OverviewPage } from "./OverviewPage";
import { PermissionPanel } from "./PermissionPanel";
import { PositionsPage } from "./PositionsPage";
import { ReportsPage } from "./ReportsPage";
import { ReservePage } from "./ReservePage";
import { SectionRail } from "./SectionRail";
import { StatusNotices, type StatusNotice } from "./StatusNotices";
import { ThemeSwitch } from "./ThemeSwitch";
import { ConnectWalletButton, WalletMenu } from "./WalletMenu";

const isView = (value: string | null): value is DashboardView => value !== null && Object.hasOwn(VIEW_LABELS, value);

/** How long a confirmed action's message stays before it closes itself; a failure stays until the trader closes it. */
const CONFIRMED_TOAST_MS = 3_500;

/** Shown on every page while a wallet's accounts are read; a spinner, since each page's layout depends on what is read. */
function LoadingWallet() {
  return (
    <div className="dash-loading" role="status">
      <progress className="spinner" aria-hidden="true" />
      <p>Reading this wallet&apos;s Phoenix, Jupiter Lend and Unliq accounts…</p>
    </div>
  );
}

export function Dashboard() {
  const client = useClient<AppClient>();
  /** False on the server and during hydration, true afterwards: the wallet plugin restores a remembered wallet on the browser's
  first render, which the server cannot know, so the page shows no wallet until hydration has matched the server's HTML. */
  const hydrated = useHydrated();
  const restoredWallet = useConnectedWallet(client);
  const connected = hydrated ? restoredWallet : null;
  /** A remembered wallet still reconnecting; until it is back, the page waits instead of asking to connect. */
  const reconnecting = useReconnectingAccount(client);
  const lenis = useLenis();
  const [explored, setExplored] = useState<string | null>(null);
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [policyOpenings, setPolicyOpenings] = useState(0);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [view, setView] = useState<DashboardView>("overview");
  const [account, setAccount] = useState<number | null>(null);
  /** Checks the trader hid with ✕ on the Overview; kept here so they stay hidden while other pages are shown. */
  const [dismissedChecks, setDismissedChecks] = useState<readonly string[]>([]);
  const [dismissedStatus, setDismissedStatus] = useState<ReturnType<typeof useUnliqActions>["status"] | null>(null);
  /** The wallet on screen: an explored address (read-only) takes precedence over the connected wallet until it is closed. */
  const owner = explored ?? connected?.account.address ?? null;
  const markets = useMarkets();
  const logos = useMemo(() => new Map((markets.data?.perps ?? []).flatMap((perp) => (perp.logoUri ? [[perp.symbol, perp.logoUri] as const] : []))), [markets.data]);
  const { data: state, error, isLoading, mutate } = useAppState(owner);
  const phoenix = usePhoenixAccounts(owner, () => void mutate());
  const { mutate: rereadCache } = useSWRConfig();
  /** The latest fresh read after the owner's own transaction; the confirmed message says so until it ends. */
  const [updating, setUpdating] = useState<{ owner: string } | null>(null);
  /** Phoenix's account details are still on their way (a failed read shows a notice instead). */
  const phoenixLoading = phoenix.data === undefined && !phoenix.error;
  const sessions = useMarketSessions(state?.subaccounts.flatMap((sub) => sub.positions.map((position) => position.symbol)) ?? []);
  /** After a transaction confirms, reads the wallet that signed it, its Phoenix accounts and its weekly report again from scratch (by
  their cache keys, so whatever wallet is on screen meanwhile is not the one read); a failed fresh read falls back to a regular one. */
  const refreshAfterAction = useCallback((wallet: string) => {
    const read = { owner: wallet };
    setUpdating(read);
    void rereadCache(phoenixStateKey(wallet));
    void rereadCache(weeklyReportKey(wallet));
    void rereadCache(appStateKey(wallet), fetchAppState(wallet, true), { revalidate: false })
      .catch(() => rereadCache(appStateKey(wallet)))
      .finally(() => setUpdating((current) => (current === read ? null : current)));
  }, [rereadCache]);
  const actions = useUnliqActions(markets.data?.markets, (state?.config?.treasuryUsdc ?? null) as Address | null, (state?.ownerUsdc ?? null) as Address | null, refreshAfterAction);
  /** Whenever another wallet comes on screen (explored, switched or disconnected in the wallet), per-wallet choices start fresh:
  the selected account, hidden checks, an open policy form and a finished action's message; an action still in progress keeps its message. */
  const [shownOwner, setShownOwner] = useState(owner);
  if (shownOwner !== owner) {
    setShownOwner(owner);
    setAccount(null);
    setDismissedChecks([]);
    setEditingPolicy(false);
    setPolicyError(null);
    if (actions.status.state !== "pending") setDismissedStatus(actions.status);
  }
  const isOwner = Boolean(connected && state && connected.account.address === state.owner);
  const ledger = state?.ledger ?? null;
  const checks = state ? deriveAccountChecks(state, phoenix.data, sessions.data ?? [], ledger?.armScore ?? DEFAULT_POLICY.armScore, isOwner) : [];

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("view");
    if (isView(requested)) setView(requested);
  }, []);

  /** Shows a page (and, for Positions, one account), keeps it in the address bar, and starts it at the top. */
  const openView = useCallback(
    (next: DashboardView, nextAccount: number | null = null) => {
      setView(next);
      setAccount(nextAccount);
      const url = new URL(window.location.href);
      if (next === "overview") url.searchParams.delete("view");
      else url.searchParams.set("view", next);
      window.history.replaceState(null, "", url);
      if (lenis) lenis.scrollTo(0, { immediate: true });
      else window.scrollTo({ top: 0 });
    },
    [lenis],
  );

  /** Shows a pasted wallet read-only, even while a wallet is connected, and clears the box for the next address. Pasting the connected
  wallet's own address returns to it. */
  function explore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const field = form.elements.namedItem("address") as HTMLInputElement;
    const value = field.value.trim();
    if (!isAddress(value)) {
      field.setCustomValidity("This is not a Solana wallet address. Paste the full address.");
      field.reportValidity();
      return;
    }
    setExplored(value === connected?.account.address ? null : value);
    form.reset();
  }

  /** Opens the policy form fresh: each opening remounts it, so values typed before a Cancel do not carry over. */
  function editPolicy() {
    setPolicyOpenings((count) => count + 1);
    setEditingPolicy(true);
  }

  async function savePolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const readNumber = (name: string) => Number(fields.get(name));
    const stormStartTs = fromDateTimeInput(String(fields.get("stormStart") ?? ""));
    const stormEndTs = fromDateTimeInput(String(fields.get("stormEnd") ?? ""));
    const triggerScore = readNumber("trigger");
    const targetScore = readNumber("target");
    const armScore = readNumber("arm");
    if (targetScore + POLICY_BOUNDS.minTargetGap > triggerScore) {
      setPolicyError(`The top-up score must be at least ${POLICY_BOUNDS.minTargetGap} below the rescue score.`);
      return;
    }
    if (armScore > triggerScore) {
      setPolicyError("The score at which money is prepared cannot be above the rescue score.");
      return;
    }
    const noStorm = stormStartTs === 0n && stormEndTs === 0n;
    if (!noStorm && (stormStartTs === 0n || stormEndTs <= stormStartTs || stormEndTs - stormStartTs > BigInt(POLICY_BOUNDS.maxStormSecs))) {
      setPolicyError(`Give the event both a start and an end, with the end after the start and at most ${TERMS.stormMaxDays} days later. Clear both to remove it.`);
      return;
    }
    setPolicyError(null);
    const ok = await actions.setPolicy({
      armScore,
      triggerScore,
      targetScore,
      lendShareBps: Math.round(readNumber("lend") * 100),
      sweepWindowSecs: Math.round(readNumber("window") * 60),
      earlyTrigger: fields.get("early") === "on",
      lockHours: readNumber("lockHours"),
      crossAllowance: usdcToAtoms(String(fields.get("allowance") ?? "0")),
      weeklyLimit: usdcToAtoms(String(fields.get("weeklyLimit") ?? "0")),
      stormStartTs,
      stormEndTs,
    });
    if (ok) setEditingPolicy(false);
  }

  /** Setup and data problems, worded for users; the technical cause stays in the operator detail. */
  const notices: StatusNotice[] = [];
  if (!publicConfig.programId) {
    notices.push({ id: "program-id", tone: "bad", title: "Unliq isn't set up on this site", body: "No Unliq program is configured here, so this page cannot read live data or attach a reserve.", detail: "NEXT_PUBLIC_UNLIQ_PROGRAM_ID is not set." });
  } else if (!publicConfig.lookupTable) {
    notices.push({ id: "lookup-table", tone: "warn", title: "Some wallets can't act here yet", body: "Unliq's actions need a wallet that signs Solana's newest transaction format (v1). Viewing works with any wallet.", detail: "No address lookup table is set (NEXT_PUBLIC_UNLIQ_LOOKUP_TABLE), which wallets that sign only v0 transactions need." });
  }
  if (state && !state.programDeployed) {
    notices.push({ id: "not-deployed", tone: "warn", title: "Unliq isn't live on this network yet", body: "Attaching a reserve is turned off. The Phoenix data on this page is live.", detail: `Program ${state.programId} has no deployed code on this network.` });
  } else if (state && !state.config) {
    notices.push({ id: "no-config", tone: "warn", title: "Unliq isn't set up yet", body: "The program is live, but its settings have not been created yet, so attaching a reserve is turned off.", detail: "The program's config account has not been initialized (init_config)." });
  }
  if (markets.error) {
    notices.push({ id: "markets", tone: "bad", title: "Phoenix market data couldn't load", body: "Market names and prices may be missing. Try again in a moment.", detail: markets.error.message, action: { label: "Try again", run: () => void markets.mutate() } });
  }
  if (state && error) {
    notices.push({ id: "stale", tone: "bad", title: "The latest figures couldn't be read", body: "The figures on this page are from the previous read. The page tries again on its own, about once a minute.", detail: error.message, action: { label: "Try again", run: () => void mutate() } });
  }
  if (owner && phoenix.error) {
    notices.push({ id: "phoenix-api", tone: "warn", title: "Phoenix's live details couldn't load", body: "Entry prices, stop-losses, Phoenix's risk tiers and Phoenix history may be missing. Unliq's own figures are unaffected.", detail: (phoenix.error as Error).message, action: { label: "Try again", run: () => void phoenix.mutate() } });
  }

  const status = actions.status;
  /** A hidden message stays hidden; the next action shows its own. */
  const shownStatus = status === dismissedStatus ? null : status;
  const updatingShown = updating?.owner === owner;
  const confirmedShown = shownStatus?.state === "done" && !updatingShown;
  /** The pointer is over the toast or focus is inside it; its timer waits, so its Solscan link cannot vanish while it is reached. */
  const [toastHeld, setToastHeld] = useState(false);
  useEffect(() => {
    if (!confirmedShown || toastHeld) return;
    const timer = setTimeout(() => setDismissedStatus(status), CONFIRMED_TOAST_MS);
    return () => clearTimeout(timer);
  }, [confirmedShown, toastHeld, status]);
  const counts = { overview: checks.filter((check) => check.tone !== "info").length, positions: state?.subaccounts.reduce((total, sub) => total + sub.positions.length, 0) };
  return (
    <div className="dash-shell">
      <DashboardSidebar view={view} onView={openView} accounts={state?.subaccounts ?? []} counts={counts} live={owner ? phoenix.live : null} />
      <div className="dash-body">
        <header className="dash-top">
          <form className="explore" onSubmit={explore} role="search" aria-label="Explore a wallet">
            <label className="visually-hidden" htmlFor="explore-address">
              Wallet address to explore
            </label>
            <span className="explore-field">
              <Icon name="search" size={18} />
              <input id="explore-address" className="input" name="address" placeholder="Paste a wallet address" autoComplete="off" spellCheck={false} required onInput={(event) => event.currentTarget.setCustomValidity("")} />
            </span>
            <button type="submit" className="btn">
              <ButtonLabel>Explore</ButtonLabel>
            </button>
          </form>
          <div className="dash-title">
            <h1 className="visually-hidden">{VIEW_LABELS[view]}</h1>
            {explored && (
              <p className="explore-note">
                <Icon name="eye" size={16} />
                <span>Wallet {shortAddress(explored)}, read-only</span>
                <button type="button" className="explore-close" onClick={() => setExplored(null)} aria-label={connected ? "Stop exploring and show your connected wallet" : "Stop exploring this wallet"} title={connected ? "Back to your wallet" : "Stop exploring"}>
                  <Icon name="close" size={14} weight="bold" />
                </button>
              </p>
            )}
          </div>
          <div className="dash-top-actions">
            <ThemeSwitch />
            <StatusNotices notices={notices} />
            {!connected && <ConnectWalletButton className="btn btn-small btn-primary" />}
            <WalletMenu />
          </div>
        </header>

        <main className="app-main dash-main">
          <div
            className="status-line"
            role="status"
            aria-live="polite"
            onPointerEnter={() => setToastHeld(true)}
            onPointerLeave={() => setToastHeld(false)}
            onFocus={() => setToastHeld(true)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setToastHeld(false);
            }}
          >
            {shownStatus && shownStatus.state !== "idle" && <ActionToast status={shownStatus} updating={updatingShown} onClose={() => setDismissedStatus(status)} />}
          </div>

          {!owner && (hydrated && reconnecting ? <LoadingWallet /> : <NoWalletOverview />)}

          {owner && !state && isLoading && <LoadingWallet />}

          {owner && !state && error && (
            <section className="panel state" aria-labelledby="error-title">
              <span className="orb">
                <Icon name="error" size={26} />
              </span>
              <h2 id="error-title">Live data could not be read</h2>
              <p className="muted">{error.message}</p>
              <RetryButton className="btn" onRetry={() => void mutate()} />
            </section>
          )}

          {state && view === "overview" && <OverviewPage key={state.owner} state={state} phoenix={phoenix.data} phoenixLoading={phoenixLoading} checks={checks} dismissedChecks={dismissedChecks} onDismissCheck={(id) => setDismissedChecks((ids) => [...ids, id])} logos={logos} onView={openView} isOwner={isOwner} onEditPolicy={editPolicy} />}
          {state && view === "positions" && <PositionsPage key={state.owner} state={state} phoenix={phoenix.data} phoenixLoading={phoenixLoading} actions={actions} isOwner={isOwner} account={account} onAccount={setAccount} onEditPolicy={editPolicy} logos={logos} />}
          {state && view === "activity" && <ActivityPage key={state.owner} state={state} symbols={(markets.data?.perps ?? []).map((perp) => perp.symbol).sort()} />}
          {state && view === "reserve" && (
            <ReservePage
              key={state.owner}
              state={state}
              actions={actions}
              isOwner={isOwner}
              offReason={!state.programDeployed ? "Attaching a reserve is turned off here: Unliq isn't live on this network yet." : !state.config ? "Attaching a reserve is turned off here: Unliq's settings haven't been created on this network yet." : null}
            />
          )}
          {state && view === "permission" && <PermissionPanel key={state.owner} state={state} actions={actions} isOwner={isOwner} />}
          {state && view === "reports" && <ReportsPage key={state.owner} state={state} />}

          <Dialog
            open={editingPolicy}
            title="Rescue policy"
            onClose={() => setEditingPolicy(false)}
            variant="drawer"
            className="policy-drawer"
            header={
              <div className="details-title">
                <IconTile name="sliders" tone="info" size={22} />
                <div>
                  <h2>Rescue policy</h2>
                  <p className="muted">Applies to every position Unliq protects.</p>
                </div>
              </div>
            }
          >
            {ledger && (
              <form key={policyOpenings} className="policy-form" onSubmit={savePolicy}>
                <SectionRail
                  label="Policy sections"
                  sections={[
                    {
                      title: "Scores",
                      icon: "gauge",
                      content: (
                        <>
                <AmountField name="trigger" label="Rescue at score" hint={`Between ${POLICY_BOUNDS.minTriggerScore} and ${POLICY_BOUNDS.maxTriggerScore}. Phoenix liquidates at ${TERMS.liquidationScore}.`} min={POLICY_BOUNDS.minTriggerScore} max={POLICY_BOUNDS.maxTriggerScore} step="1" defaultValue={String(ledger.triggerScore)} error="Use a score inside the allowed range." />
                <AmountField name="target" label="Top up to score" hint={`At least ${POLICY_BOUNDS.minTargetScore}, and at least ${POLICY_BOUNDS.minTargetGap} below the rescue score.`} min={POLICY_BOUNDS.minTargetScore} max={POLICY_BOUNDS.maxTriggerScore - POLICY_BOUNDS.minTargetGap} step="1" defaultValue={String(ledger.targetScore)} error={`Use a score from ${POLICY_BOUNDS.minTargetScore} to ${POLICY_BOUNDS.maxTriggerScore - POLICY_BOUNDS.minTargetGap}.`} />
                <AmountField name="arm" label="Prepare money at score" hint={`Moves money out of Jupiter Lend early. At least ${POLICY_BOUNDS.minArmScore}, at most the rescue score.`} min={POLICY_BOUNDS.minArmScore} max={POLICY_BOUNDS.maxTriggerScore} step="1" defaultValue={String(ledger.armScore)} error="Use a score inside the allowed range." />
                        </>
                      ),
                    },
                    {
                      title: "Money",
                      icon: "coins",
                      content: (
                        <>
                <AmountField name="lend" label="Share of deposits sent to Jupiter Lend (%)" hint="The rest stays instant." min={0} max={100} step="1" defaultValue={String(ledger.lendShareBps / 100)} error="Use 0 to 100." />
                <AmountField name="allowance" label="My idle cross-account USDC a rescue may use (USDC)" hint="0 turns this off. This money is used before your reserve, is never charged a fee, and is counted back first when money returns." min={0} max={MAX_USDC_AMOUNT} defaultValue={String(atomsToUsdc(ledger.crossAllowance))} error="Use 0 or more." />
                <AmountField name="weeklyLimit" label="Weekly loss limit (USDC)" hint={`0 turns this off. The money Unliq has in your positions plus the money that did not come back in the last ${TERMS.lossWindowDays} days stays under this limit, across all positions. Once it is reached, Unliq stops adding money. It limits Unliq only, never your own trades.`} min={0} max={MAX_USDC_AMOUNT} defaultValue={String(atomsToUsdc(ledger.weeklyLimit))} error="Use 0 or more." />
                        </>
                      ),
                    },
                    {
                      title: "Timing",
                      icon: "hourglass",
                      content: (
                        <>
                <AmountField name="window" label="Safe window before money returns (minutes)" hint={`Between ${POLICY_BOUNDS.minSweepWindowSecs / 60} minutes and ${POLICY_BOUNDS.maxSweepWindowSecs / 3600} hours.`} min={POLICY_BOUNDS.minSweepWindowSecs / 60} max={POLICY_BOUNDS.maxSweepWindowSecs / 60} step="1" defaultValue={String(ledger.sweepWindowSecs / 60)} error={`Use ${POLICY_BOUNDS.minSweepWindowSecs / 60} to ${POLICY_BOUNDS.maxSweepWindowSecs / 60} minutes.`} />
                <label className="field field-check">
                  <input className="field-check-box" type="checkbox" name="early" defaultChecked={ledger.earlyTrigger} />
                  <span>
                    Rescue before Phoenix cancels my orders
                    <span className="hint">
                      {" "}
                      On most Phoenix markets, risk-increasing orders start being cancelled around score {TERMS.cancelTierScore}. With this on, a rescue starts just below that instead of at your rescue score, which uses your limits sooner.
                    </span>
                  </span>
                </label>
                <AmountField name="lockHours" label="Weekend cover for stock and gold markets (hours)" hint={`Funding cover while those markets are closed. ${TERMS.weekendClosedHours} covers a normal weekend, ${TERMS.holidayClosedHours} a holiday weekend. Between ${POLICY_BOUNDS.minLockHours} and ${POLICY_BOUNDS.maxLockHours}.`} min={POLICY_BOUNDS.minLockHours} max={POLICY_BOUNDS.maxLockHours} step="1" defaultValue={String(ledger.lockHours)} error={`Use ${POLICY_BOUNDS.minLockHours} to ${POLICY_BOUNDS.maxLockHours} hours.`} />
                        </>
                      ),
                    },
                    {
                      title: "Storm Mode",
                      icon: "bolt",
                      content: (
                        <>
                <DateTimeField name="stormStart" label="Storm Mode: event starts" hint={`Mark a scheduled event, such as a rate decision. From ${TERMS.stormLeadMinutes} minutes before it until it ends, Unliq keeps the next rescue for each position ready in the instant tier, within your limits. Money moved there earns no Jupiter Lend yield while it waits. After the event ends, once a position's score is more than ${TERMS.armReleaseBand} below the score at which money is prepared, the money prepared for it goes back to Jupiter Lend, apart from your usual instant share. Leave both times empty for no event.`} defaultValue={toDateTimeInput(ledger.stormStartTs)} />
                <DateTimeField name="stormEnd" label="Storm Mode: event ends" hint={`At most ${TERMS.stormMaxDays} days after the start. Times are in your time zone.`} defaultValue={toDateTimeInput(ledger.stormEndTs)} />
                        </>
                      ),
                    },
                  ]}
                />
                <div className="policy-foot">
                  {policyError && (
                    <Notice tone="error" role="alert">
                      {policyError}
                    </Notice>
                  )}
                  <ActionFailure status={status} />
                  <div className="toolbar">
                    <button type="submit" className="btn btn-primary" disabled={status.state === "pending"}>
                      <ActionButtonLabel status={status} idle="Confirm in wallet" />
                    </button>
                    <button type="button" className="btn" onClick={() => setEditingPolicy(false)}>
                      <ButtonLabel>Cancel</ButtonLabel>
                    </button>
                  </div>
                </div>
              </form>
            )}
          </Dialog>
        </main>
        <DashboardTabBar view={view} onView={openView} />
      </div>
    </div>
  );
}
