import type { ReactNode } from "react";

import type { useUnliqActions } from "@/lib/useUnliqActions";

import { Icon } from "./Icon";

type ActionStatus = ReturnType<typeof useUnliqActions>["status"];

/** The content of a button that sends an action: while `action` (any action when unset) runs, a spinner and the step it waits on,
"Waiting for your wallet…" then "Confirming on the network…"; otherwise `icon` and `idle`. */
export function ActionButtonLabel({ status, idle, icon, action }: { status: ActionStatus; idle: string; icon?: ReactNode; action?: string }) {
  if (status.state !== "pending" || (action !== undefined && status.label !== action)) {
    return (
      <>
        {icon}
        <ButtonLabel>{idle}</ButtonLabel>
      </>
    );
  }
  return (
    <>
      <progress className="spinner spinner-small" aria-hidden="true" />
      <ButtonLabel>{status.step === "wallet" ? "Waiting for your wallet…" : "Confirming on the network…"}</ButtonLabel>
    </>
  );
}

/** Button text that rolls up on hover while an identical copy rolls in from below; the copy is hidden from assistive technology. */
export function ButtonLabel({ children }: { children: string }) {
  return (
    <span className="roll">
      <span>{children}</span>
      <span aria-hidden="true">{children}</span>
    </span>
  );
}

/** "Try again" with a refresh icon, for a read or request that failed. */
export function RetryButton({ onRetry, className = "btn btn-small" }: { onRetry: () => void; className?: string }) {
  return (
    <button type="button" className={className} onClick={onRetry}>
      <Icon name="refresh" size={16} />
      <ButtonLabel>Try again</ButtonLabel>
    </button>
  );
}

/** Round arrow badge whose arrow slides out to the right on hover as a second arrow slides in from the left. */
export function ButtonArrow() {
  return (
    <span className="btn-arrow" aria-hidden="true">
      <Icon name="arrow" size={14} />
      <Icon name="arrow" size={14} />
    </span>
  );
}
