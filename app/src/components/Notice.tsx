import type { ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

type NoticeTone = "info" | "warn" | "error";

const TONE_ICON: Record<NoticeTone, IconName> = { info: "info", warn: "warning", error: "error" };

/** A one-line message in a box with an icon for its tone. */
export function Notice({ tone, children, role }: { tone: NoticeTone; children: ReactNode; role?: "alert" }) {
  return (
    <p className={`notice notice-${tone}`} role={role}>
      <span className="notice-icon">
        <Icon name={TONE_ICON[tone]} size={20} weight="duotone" />
      </span>
      <span>{children}</span>
    </p>
  );
}
