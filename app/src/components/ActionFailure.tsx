"use client";

import { useState } from "react";

import type { useUnliqActions } from "@/lib/useUnliqActions";
import { Notice } from "./Notice";

type ActionStatus = ReturnType<typeof useUnliqActions>["status"];

/** An action's failure shown inside the dialog whose form started it, since a modal hides the page's status line. The status the
form opened with is ignored, so an earlier action's failure never shows here; the form must remount on each opening. */
export function ActionFailure({ status }: { status: ActionStatus }) {
  const [openedWith] = useState(status);
  if (status === openedWith || status.state !== "error") return null;
  return (
    <Notice tone="error" role="alert">
      {status.label} failed: {status.message}
    </Notice>
  );
}
