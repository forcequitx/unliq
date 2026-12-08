import type { ReactNode } from "react";

import { publicConfig } from "@/lib/env";
import { formatDay, formatTime } from "@/lib/format";

import { Icon, IconTile, type IconName, type IconTone } from "./Icon";
import { SideTag } from "./SideTag";
import { SkeletonBar } from "./Skeleton";

export type LedgerRow = {
  id: string;
  /** Milliseconds since the epoch. */
  time: number;
  icon: IconName;
  tone: IconTone;
  title: string;
  side: { side: "long" | "short"; label: string } | null;
  /** One cell per heading in `columns`. */
  cells: ReactNode[];
  /** The amount or status under `last`; omitted when the table has no last column. */
  last?: ReactNode;
  signature: string | null;
};

type Columns = {
  /** Headings between Event and the last column, such as Account, Price or Fee. */
  columns: readonly string[];
  last?: string;
};

type Props = Columns & {
  rows: readonly LedgerRow[];
  /** Groups rows under a heading per day; off when the rows are sorted by something other than time. */
  byDay: boolean;
  label: string;
};

function LedgerHead({ columns, last }: Columns) {
  return (
    <thead>
      <tr>
        <th scope="col">Time</th>
        <th scope="col">Event</th>
        {columns.map((heading) => (
          <th key={heading} scope="col">
            {heading}
          </th>
        ))}
        {last && (
          <th scope="col" className="num">
            {last}
          </th>
        )}
        <th scope="col" className="ledger-tx">
          <span className="visually-hidden">Transaction</span>
        </th>
      </tr>
    </thead>
  );
}

/** The ledger while its rows load: the same headings and cells, each holding a pulsing bar, so the table keeps its columns on wide
panels and its stacked cards on narrow ones. `linked` keeps the room of the Solscan link the loaded rows will carry. */
export function LedgerSkeleton({ columns, last, rows, label, linked }: Columns & { rows: number; label: string; linked: boolean }) {
  return (
    <table className="ledger" aria-label={label} aria-busy="true">
      <LedgerHead columns={columns} last={last} />
      <tbody aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <tr key={index}>
            <td data-label="Time" className="ledger-time">
              <SkeletonBar />
            </td>
            <td className="ledger-event">
              <span className="ledger-event-body">
                <SkeletonBar shape="tile" />
                <SkeletonBar shape="text" />
              </span>
            </td>
            {columns.map((heading) => (
              <td key={heading} data-label={heading}>
                <SkeletonBar />
              </td>
            ))}
            {last && (
              <td data-label={last} className="num">
                <SkeletonBar />
              </td>
            )}
            <td className="ledger-tx">
              {linked && (
                <span className="ledger-link skeleton-room">
                  <Icon name="external" size={16} />
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Activity as a ledger: a row per event with its figures in columns, grouped by day under a heading that stays in view, and
the transaction as a Solscan icon in the last column. Narrow panels show each row as a stacked card. */
export function LedgerTable({ columns, last, rows, byDay, label }: Props) {
  const groups = byDay ? groupByDay(rows) : [{ day: null, rows }];
  const span = columns.length + (last ? 4 : 3);
  return (
    <table className="ledger" aria-label={label}>
      <LedgerHead columns={columns} last={last} />
      {groups.map((group, index) => (
        <tbody key={`${group.day ?? "all"}-${index}`}>
          {group.day && (
            <tr className="ledger-day">
              <th scope="rowgroup" colSpan={span}>
                {group.day}
              </th>
            </tr>
          )}
          {group.rows.map((row) => (
            <tr key={row.id}>
              <td data-label="Time" className="ledger-time">
                <time dateTime={new Date(row.time).toISOString()}>{byDay ? formatTime(row.time) : `${formatDay(row.time)}, ${formatTime(row.time)}`}</time>
              </td>
              <td className="ledger-event">
                <span className="ledger-event-body">
                  <IconTile name={row.icon} tone={row.tone} size={16} />
                  <strong>{row.title}</strong>
                  {row.side && <SideTag side={row.side.side} label={row.side.label} />}
                </span>
              </td>
              {row.cells.map((cell, index) => (
                <td key={columns[index]} data-label={columns[index]}>
                  {cell}
                </td>
              ))}
              {last && (
                <td data-label={last} className="num">
                  {row.last}
                </td>
              )}
              <td className="ledger-tx">
                {row.signature && (
                  <a className="ledger-link" href={`${publicConfig.explorerUrl}/tx/${row.signature}`} target="_blank" rel="noreferrer" aria-label="View the transaction on Solscan" title="View on Solscan">
                    <Icon name="external" size={16} />
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}

/** Consecutive rows that fall on the same day, in their given order. */
function groupByDay(rows: readonly LedgerRow[]): { day: string; rows: LedgerRow[] }[] {
  const groups: { day: string; rows: LedgerRow[] }[] = [];
  for (const row of rows) {
    const day = formatDay(row.time);
    const current = groups.at(-1);
    if (current?.day === day) current.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}
