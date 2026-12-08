import type { ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

type Props = {
  icon: IconName;
  title: string;
  children: ReactNode;
  action?: ReactNode;
  /** Sizing and framing from the caller, such as `panel list-state` for a standalone box. */
  className?: string;
  heading?: "h2" | "h3";
  titleId?: string;
};

/** The dashboard's empty state: an icon, a heading, one sentence and an optional action, centred in the space a filled list takes. */
export function EmptyState({ icon, title, children, action, className, heading: Heading = "h3", titleId }: Props) {
  return (
    <div className={`state empty-state${className ? ` ${className}` : ""}`}>
      <span className="orb">
        <Icon name={icon} size={24} />
      </span>
      <Heading id={titleId}>{title}</Heading>
      <p className="muted">{children}</p>
      {action}
    </div>
  );
}
