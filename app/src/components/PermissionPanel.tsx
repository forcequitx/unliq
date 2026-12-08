"use client";

import { PHOENIX_DEPOSIT_PERMISSION, SECS_PER_DAY, UNLIQ_PERMISSION_BITS } from "@unliq/client";

import { permissionStatus } from "@/lib/accountChecks";
import { formatDate } from "@/lib/format";
import { TERMS } from "@/lib/terms";
import type { AppState } from "@/lib/types";
import type { useUnliqActions } from "@/lib/useUnliqActions";

import { ActionButtonLabel } from "./ButtonParts";
import { Ring } from "./Gauges";
import { Icon } from "./Icon";
import { Notice } from "./Notice";
import { PageHero, StatTile, StatTiles } from "./PageHero";

const DESCRIPTION =
  "Phoenix enforces this grant. Unliq's guard may deposit into your accounts and act on positions, but Phoenix never lets it withdraw. Unliq's own code limits it further to rescues, weekend locks and sweep-backs.";

/** The Phoenix grant Unliq's guard acts under: its status and actions left, renew and revoke, and what it allows as colour tiles. */
export function PermissionPanel({ state, actions, isOwner }: { state: AppState; actions: ReturnType<typeof useUnliqActions>; isOwner: boolean }) {
  const permission = state.permission;
  const { active, expiringSoon } = permissionStatus(state);
  const pending = actions.status.state === "pending";

  if (permission === null) {
    return (
      <section className="panel" aria-labelledby="permission-title">
        <h2 id="permission-title" className="visually-hidden">
          Phoenix permission
        </h2>
        <div className="state">
          <span className="orb">
            <Icon name="shield" size={26} />
          </span>
          <h3>No grant yet</h3>
          <p>{DESCRIPTION}</p>
          {!state.ledger && <p className="muted">The grant is created when you attach Unliq.</p>}
        </div>
        {isOwner && state.ledger && (
          <div className="toolbar">
            <button type="button" className="btn btn-small" onClick={() => actions.renewPermission()} disabled={pending}>
              <ActionButtonLabel status={actions.status} action="Renew permission" icon={<Icon name="refresh" size={16} />} idle={`Renew for ${TERMS.permissionDays} days`} />
            </button>
          </div>
        )}
      </section>
    );
  }

  const daysLeft = Math.max(0, Math.ceil((Number(permission.expiresAt) - state.nowSecs) / SECS_PER_DAY));
  const actionsLeft = Number(permission.actionsRemaining);
  const expired = Number(permission.expiresAt) <= state.nowSecs;
  /** Why an inactive grant cannot be used: revoking clears its rights, a grant changed outside Unliq can lack one, otherwise its date
  passed or its actions ran out. Renewing sets every right again. */
  const inactiveReason =
    (permission.bits & PHOENIX_DEPOSIT_PERMISSION) === 0n ? "Revoked" : (permission.bits & UNLIQ_PERMISSION_BITS) !== UNLIQ_PERMISSION_BITS ? "Missing a right" : expired ? "Expired" : "No actions left";

  return (
    <div className="dash-section">
      <PageHero
        titleId="permission-title"
        label="Phoenix permission"
        value={
          <span className="hero-status" data-tone={active ? "good" : "bad"}>
            <Icon name={active ? "checkCircle" : "prohibit"} size={30} weight="fill" />
            {active ? "Active" : inactiveReason}
          </span>
        }
        aside={<Ring fraction={actionsLeft / TERMS.permissionActions} figure={actionsLeft.toString()} caption="actions left" />}
      >
        <p className="page-hero-note">{DESCRIPTION}</p>
        {isOwner && state.ledger && (
          <div className="page-hero-actions">
            <button type="button" className="btn btn-primary" onClick={() => actions.renewPermission()} disabled={pending}>
              <ActionButtonLabel status={actions.status} action="Renew permission" icon={<Icon name="refresh" size={16} />} idle={`Renew for ${TERMS.permissionDays} days`} />
            </button>
            <button type="button" className="btn" onClick={() => actions.revokePermission()} disabled={!active || pending}>
              <ActionButtonLabel status={actions.status} action="Revoke permission" icon={<Icon name="prohibit" size={16} />} idle="Revoke" />
            </button>
          </div>
        )}
      </PageHero>
      {expiringSoon && <Notice tone="warn">The grant ends soon. Renew it so the reserve can keep rescuing you.</Notice>}
      <StatTiles label="Grant details">
        <StatTile hue="orange" icon="calendar" label="Expires" value={formatDate(permission.expiresAt)} note={expired ? "Ended" : `In ${daysLeft} day${daysLeft === 1 ? "" : "s"}`} />
        <StatTile hue="amber" icon="arrowDown" label="Guard may deposit" value={active ? "Yes" : "No"} note={active ? "Into your Phoenix accounts" : "Until the grant is renewed"} />
        <StatTile hue="teal" icon="prohibit" label="Guard may withdraw" value="Never" note="Phoenix refuses it" />
      </StatTiles>
    </div>
  );
}
