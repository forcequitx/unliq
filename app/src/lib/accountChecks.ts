import { SECS_PER_DAY, UNLIQ_PERMISSION_BITS, USDC, type PhoenixPermission } from "@unliq/client";

import { accountName, formatUsd, formatUsdc } from "./format";
import type { MarketSession, PhoenixTraderState, RiskTier } from "./phoenixApi";
import type { AppState } from "./types";

/** A check shown before the trader acts, derived only from live data. */
export type AccountCheck = { id: string; tone: "bad" | "warn" | "info"; title: string; body: string };

const GRANT_WARN_SECS = 14 * SECS_PER_DAY;
const GRANT_WARN_ACTIONS = 50n;
/** Solana's target slot time, used only to say roughly how long a Phoenix cooldown lasts. */
const SLOT_SECS = 0.4;

/** Whether Unliq's Phoenix grant still holds every right Unliq uses (deposits for rescues and locks, the position authority for
cross funding, sweeps and settling). A count of 0 means every granted action is used (Phoenix refuses to set 0). */
export function grantActive(permission: PhoenixPermission | null, nowSecs: number): permission is PhoenixPermission {
  return permission !== null && (permission.bits & UNLIQ_PERMISSION_BITS) === UNLIQ_PERMISSION_BITS && Number(permission.expiresAt) > nowSecs && permission.actionsRemaining !== 0n;
}

/** Whether the grant is active, and whether it ends within 14 days or 50 actions. */
export function permissionStatus(state: AppState): { active: boolean; expiringSoon: boolean } {
  const permission = state.permission;
  const active = grantActive(permission, state.nowSecs);
  const expiringSoon = active && (Number(permission.expiresAt) - state.nowSecs < GRANT_WARN_SECS || permission.actionsRemaining < GRANT_WARN_ACTIONS);
  return { active, expiringSoon };
}

const TIER_TEXT: Partial<Record<RiskTier, { tone: AccountCheck["tone"]; title: string; body: string }>> = {
  atRisk: { tone: "warn", title: "is at risk on Phoenix", body: "Phoenix rates this account at risk. Add collateral, reduce the position, or make sure an Unliq limit covers it." },
  cancellable: { tone: "warn", title: "can have orders cancelled", body: "Phoenix can now cancel this account's risk-increasing orders. Liquidation comes next if the price keeps moving against it." },
  liquidatable: { tone: "bad", title: "can be liquidated now", body: "Phoenix can liquidate this account at any moment. Add collateral or reduce the position now." },
  backstopLiquidatable: { tone: "bad", title: "is in backstop liquidation", body: "Phoenix's backstop can take over this account now. Add collateral or reduce the position now." },
  highRisk: { tone: "bad", title: "is at high risk", body: "Phoenix rates this account high risk. Add collateral or reduce the position now." },
};

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

/** Every check for one wallet, most urgent first. The checks that ask for an action only its owner can take (attach, set a limit,
renew the grant) are left out when `isOwner` is false, as for a wallet explored read-only. */
export function deriveAccountChecks(state: AppState, phoenix: PhoenixTraderState | undefined, sessions: readonly MarketSession[], armScore: number, isOwner: boolean): AccountCheck[] {
  const checks: AccountCheck[] = [];
  const held = state.subaccounts.filter((view) => view.positions.length > 0);

  if (isOwner && !state.ledger && held.length > 0) {
    checks.push({ id: "attach", tone: "warn", title: "Your positions are not protected yet", body: "Attach Unliq on the Reserve page, then set a limit for each Phoenix account you want the reserve to cover." });
  }
  if (isOwner && state.ledger) {
    for (const view of held.filter((candidate) => candidate.protection === "off")) {
      const close = view.risk.score !== null && view.risk.score >= BigInt(armScore);
      checks.push({ id: `unprotected-${view.index}`, tone: close ? "bad" : "warn", title: `${accountName(view.index)} is not protected`, body: `Set a limit on the Positions page so the reserve can top it up before Phoenix liquidates it.${close ? " It is already close to liquidation." : ""}` });
    }
  }

  /** Rescues and locks move whole USDC (`round_down_to_usdc` in the program), so protection that could add under 1 USDC adds nothing. */
  for (const view of isOwner ? held : []) {
    if (view.draws === null || view.draws.best >= USDC) continue;
    const close = view.risk.score !== null && view.risk.score >= BigInt(armScore);
    checks.push({
      id: `too-small-${view.index}`,
      tone: close ? "bad" : "warn",
      title: `${accountName(view.index)} cannot be rescued right now`,
      body: `Unliq could add ${formatUsdc(view.draws.best)} to it, and a rescue moves whole USDC only, so it needs at least 1 USDC. Deposit more on the Reserve page, or raise this account's limit or your weekly loss limit.`,
    });
  }

  const grant = permissionStatus(state);
  if (isOwner && state.units.length > 0 && !grant.active) {
    checks.push({ id: "grant-off", tone: "bad", title: "Unliq can't rescue right now", body: "The Phoenix permission has ended or was revoked. Renew it on the Phoenix permission page so your limits work again." });
  } else if (isOwner && grant.expiringSoon) {
    checks.push({ id: "grant-soon", tone: "warn", title: "The Phoenix permission ends soon", body: "Renew it on the Phoenix permission page so the reserve can keep rescuing you." });
  }

  for (const account of phoenix?.accounts ?? []) {
    const tier = account.riskTier ? TIER_TEXT[account.riskTier] : undefined;
    if (tier && account.positions.length > 0) checks.push({ id: `tier-${account.index}`, tone: tier.tone, title: `${accountName(account.index)} ${tier.title}`, body: tier.body });
    for (const position of account.positions) {
      const server = state.subaccounts.find((view) => view.index === account.index)?.positions.find((candidate) => candidate.symbol === position.symbol);
      const liquidation = position.liquidationUsd ?? server?.liquidationNowUsd ?? null;
      if (liquidation === null) continue;
      const dead = position.stopLossesUsd.find((price) => (position.long ? price <= liquidation : price >= liquidation));
      if (dead !== undefined) {
        checks.push({
          id: `stop-${account.index}-${position.symbol}`,
          tone: "bad",
          title: `The ${position.symbol} stop-loss can never fire`,
          body: `It is set at ${formatUsd(dead)}, ${position.long ? "below" : "above"} the liquidation price of ${formatUsd(liquidation)} in ${accountName(account.index).toLowerCase()}. Phoenix liquidates first, so move the stop-loss or rely on an Unliq limit.`,
        });
      }
    }
    if (account.cooldownEndsSlot !== null && phoenix && account.cooldownEndsSlot > phoenix.slot) {
      const minutes = Math.max(1, Math.round(((account.cooldownEndsSlot - phoenix.slot) * SLOT_SECS) / 60));
      checks.push({ id: `cooldown-${account.index}`, tone: "info", title: `Withdrawals from ${accountName(account.index).toLowerCase()} unlock in about ${minutes} min`, body: "Phoenix holds back withdrawals for a short time after a deposit." });
    }
  }

  if (state.ledger && state.reserve.lendWithdrawable < state.reserve.lend) {
    checks.push({ id: "jupiter", tone: "warn", title: `Jupiter Lend can pay out ${formatUsdc(state.reserve.lendWithdrawable)} right now`, body: `The reserve has ${formatUsdc(state.reserve.lend)} there. A rescue uses the instant part first and only what Jupiter's vault can pay out.` });
  }

  const bySymbol = new Map<string, number[]>();
  for (const view of held) for (const position of view.positions) bySymbol.set(position.symbol, [...(bySymbol.get(position.symbol) ?? []), view.index]);
  for (const [symbol, accounts] of bySymbol) {
    if (accounts.length > 1) checks.push({ id: `same-${symbol}`, tone: "info", title: `You hold ${symbol} in ${accounts.length} accounts`, body: `Each Phoenix account is liquidated on its own, so a position in one account does not protect ${symbol} in another. Unliq covers each account by its own limit.` });
  }

  /** Markets on the same calendar change state together, so they share one check. */
  const closing = new Map<string, MarketSession[]>();
  for (const session of sessions) {
    const soon = session.state === "open" && session.nextState === "afterHours" && session.nextChange !== null && session.nextChange - Date.now() < SECS_PER_DAY * 1000;
    if (session.state !== "afterHours" && !soon) continue;
    const key = `${session.state}-${session.nextChange === null ? "" : Math.round(session.nextChange / 60_000)}`;
    closing.set(key, [...(closing.get(key) ?? []), session]);
  }
  for (const [key, group] of closing) {
    const names = new Intl.ListFormat("en", { type: "conjunction" }).format(group.map((session) => session.symbol));
    const plural = group.length > 1;
    const next = group[0]!.nextChange;
    if (group[0]!.state === "afterHours") {
      checks.push({ id: `session-${key}`, tone: "info", title: `${names} ${plural ? "are" : "is"} trading after hours`, body: `${plural ? "Their prices" : "Its price"} can jump when the market reopens${next ? ` (${when(next)})` : ""}.${state.ledger ? ` Unliq's weekend cover is ${state.ledger.lockHours} hours.` : ""}` });
    } else {
      checks.push({ id: `session-${key}`, tone: "info", title: `${names} ${plural ? "close" : "closes"} ${when(next!)}`, body: `After the close, Phoenix keeps trading ${plural ? "them" : "it"} with a wider price band until the market reopens.` });
    }
  }

  const order: Record<AccountCheck["tone"], number> = { bad: 0, warn: 1, info: 2 };
  return checks.sort((a, b) => order[a.tone] - order[b.tone]);
}
