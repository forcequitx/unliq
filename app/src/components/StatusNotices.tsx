"use client";

import { useState } from "react";

import { ButtonLabel } from "./ButtonParts";
import { Dialog } from "./Dialog";
import { Icon, IconTile } from "./Icon";

export type StatusNotice = {
  id: string;
  tone: "warn" | "bad";
  title: string;
  body: string;
  /** Technical cause for whoever runs the site, behind a toggle. */
  detail?: string;
  action?: { label: string; run: () => void };
};

/** A solid button in the worst notice's colour with the count, opening a drawer whose coloured band says how many things need
attention, then one card per notice with its action and the operator details. */
export function StatusNotices({ notices }: { notices: StatusNotice[] }) {
  const [open, setOpen] = useState(false);
  if (notices.length === 0) {
    /** The drawer closes with its last notice, so it cannot reopen by itself when a new notice appears. */
    if (open) setOpen(false);
    return null;
  }
  const tone = notices.some((notice) => notice.tone === "bad") ? "bad" : "warn";
  const icon = tone === "bad" ? "danger" : "warning";
  const noun = notices.length === 1 ? "notice" : "notices";
  return (
    <>
      <button type="button" className="notice-trigger" data-tone={tone} aria-haspopup="dialog" aria-label={`Show ${notices.length} ${noun}`} onClick={() => setOpen(true)}>
        <Icon name={icon} size={18} weight="fill" />
        <b>{notices.length}</b>
        <span>{noun}</span>
      </button>
      <Dialog
        open={open}
        title="Status"
        onClose={() => setOpen(false)}
        variant="drawer"
        className="notice-drawer"
        header={
          <div className="notice-band" data-tone={tone}>
            <Icon name={icon} size={30} weight="duotone" />
            <div>
              <h2>{notices.length === 1 ? "1 thing needs attention" : `${notices.length} things need attention`}</h2>
              <p>Each one says what it affects and what you can do.</p>
            </div>
          </div>
        }
      >
        <ul className="notice-list">
          {notices.map((notice) => (
            <li key={notice.id} className="notice-card" data-tone={notice.tone}>
              <IconTile name={notice.tone === "bad" ? "danger" : "warning"} tone={notice.tone} size={18} />
              <div>
                <h3>{notice.title}</h3>
                <p>{notice.body}</p>
                {notice.action && (
                  <button type="button" className="btn btn-small" onClick={notice.action.run}>
                    <Icon name="refresh" size={16} />
                    <ButtonLabel>{notice.action.label}</ButtonLabel>
                  </button>
                )}
                {notice.detail && (
                  <details className="notice-detail">
                    <summary>Details for the site operator</summary>
                    <code>{notice.detail}</code>
                  </details>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
