"use client";

import { publicConfig } from "@/lib/env";
import type { useUnliqActions } from "@/lib/useUnliqActions";

import { Icon, type IconName } from "./Icon";

type ActionStatus = Exclude<ReturnType<typeof useUnliqActions>["status"], { state: "idle" }>;

/** An action's progress as a tile in the stat-tile colours: blue while it runs or the figures update, teal once confirmed, red when
it failed. A confirmed or failed one shows a close button. */
export function ActionToast({ status, updating, onClose }: { status: ActionStatus; updating: boolean; onClose: () => void }) {
  const running = status.state === "pending" || (status.state === "done" && updating);
  const tone = status.state === "error" ? "bad" : running ? "pending" : "good";
  const icon: IconName | null = status.state === "pending" && status.step === "wallet" ? "wallet" : running ? null : status.state === "error" ? "error" : "checkCircle";
  const title = status.state === "pending" ? status.label : status.state === "done" ? `${status.label} confirmed` : `${status.label} failed`;
  const body =
    status.state === "pending"
      ? status.step === "wallet"
        ? "Confirm it in your wallet."
        : "Signed. Waiting for the network to confirm it…"
      : status.state === "done"
        ? updating
          ? "Updating the figures…"
          : null
        : status.message;

  return (
    <div className="action-toast" data-tone={tone}>
      <span className="action-toast-icon">{icon ? <Icon name={icon} size={20} weight="fill" /> : <progress className="spinner spinner-small" aria-label="Waiting" />}</span>
      <div className="action-toast-text">
        <b>{title}</b>
        {body && <p>{body}</p>}
        {status.state === "done" && status.signature && (
          <a href={`${publicConfig.explorerUrl}/tx/${status.signature}`} target="_blank" rel="noreferrer">
            View it on Solscan <Icon name="external" size={14} />
          </a>
        )}
      </div>
      {status.state !== "pending" && (
        <button type="button" className="action-toast-close" aria-label="Hide this message" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  );
}
