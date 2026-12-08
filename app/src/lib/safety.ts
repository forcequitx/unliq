import type { IconName, IconTone } from "@/components/Icon";

import { TERMS } from "./terms";

/** The four limits on what Unliq can do with a trader's money, shown on the landing page and on the dashboard without a wallet. */
export const SAFETY_POINTS: { icon: IconName; tone: IconTone; title: string; body: string }[] = [
  { icon: "shield", tone: "good", title: "No withdrawal permission", body: "Phoenix itself stops Unliq's guard from withdrawing your funds." },
  { icon: "gauge", tone: "warn", title: "Hard limit per position", body: "The program never puts more than your limit into any one position." },
  { icon: "eye", tone: "info", title: "Checked after every rescue", body: "Each rescue re-reads Phoenix's margin and reverts if the result is wrong." },
  { icon: "undo", tone: "info", title: "Revoke any time", body: `The grant ends after ${TERMS.permissionDays} days or ${TERMS.permissionActions} actions, or when you revoke it.` },
];
