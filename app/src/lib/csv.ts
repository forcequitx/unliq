import { csvCell } from "@unliq/client";

/** One CSV cell: empty for a missing value, a number as written, text through the shared formula-safe `csvCell`. */
const cell = (value: string | number | null): string => (value === null ? "" : typeof value === "number" ? String(value) : csvCell(value));

export const toCsv = (rows: readonly (readonly (string | number | null)[])[]): string => rows.map((row) => row.map(cell).join(",")).join("\n");

/** How long a saved file's blob URL stays valid after the click, so the browser has started the download before it is released. */
const BLOB_URL_RELEASE_MS = 60_000;

/** Saves a blob through a temporary link, as a download named `name`. */
export function saveFile(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_RELEASE_MS);
}
