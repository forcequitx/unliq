import { U64_MAX, USDC, formatUsdc as formatUsdcAmount } from "@unliq/client";

const usdFormatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
/** Prices under a dollar (small-cap tokens) keep four significant digits, so $0.008582 is not shown as $0.01. */
const smallUsdFormatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumSignificantDigits: 2, maximumSignificantDigits: 4 });

/** Shown in place of a figure that is not known, such as a position Phoenix reports no liquidation price for. */
export const MISSING_VALUE = "—";

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING_VALUE;
  return value !== 0 && Math.abs(value) < 1 ? smallUsdFormatter.format(value) : usdFormatter.format(value);
}

/** A USD amount with its sign: "+" for zero or more, "−" (minus sign) below zero. */
export const formatSignedUsd = (value: number): string => `${value >= 0 ? "+" : "−"}${formatUsd(Math.abs(value))}`;

export const formatUsdc = (atoms: bigint): string => `${formatUsdcAmount(atoms)} USDC`;

/** A Phoenix account's name: subaccount 0 is the cross account, the others are isolated. */
export const accountName = (index: number): string => (index === 0 ? "Cross account" : `Isolated account ${index}`);

export function shortAddress(text: string): string {
  return text.length > 12 ? `${text.slice(0, 4)}…${text.slice(-4)}` : text;
}

/** Readable text of a thrown value: an Error's message, a string, or the `message` of the plain object some wallets reject with;
null when it carries none. */
export function errorMessage(error: unknown): string | null {
  const message = typeof error === "string" ? error : typeof error === "object" && error !== null && "message" in error ? error.message : null;
  return typeof message === "string" && message.trim() !== "" ? message.trim() : null;
}

/** Whether a wallet error means the trader declined the request: EIP-1193 code 4001, which Solana wallets reuse, or its wording. */
export function isWalletDecline(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : undefined;
  return code === 4001 || /reject|declin|cancel|denied/i.test(errorMessage(error) ?? "");
}

export type ScoreLevel = "safe" | "armed" | "danger";

/** Each score band in words, for screen readers beside a coloured score. */
export const SCORE_LEVEL_TEXT: Record<ScoreLevel, string> = { safe: "safe", armed: "getting close", danger: "rescue zone" };

/** Display band for a risk score against the owner's policy. */
export function scoreLevel(score: bigint | null, armScore: number, triggerScore: number): ScoreLevel {
  if (score === null || score >= BigInt(triggerScore)) return "danger";
  return score >= BigInt(armScore) ? "armed" : "safe";
}

export const usdcToAtoms = (text: string) => BigInt(Math.round(Number(text) * 1e6));

/** USDC atoms as a plain number of USDC, for form fields and limits. */
export const atomsToUsdc = (atoms: bigint): number => Number(atoms) / 1e6;

/** The most whole USDC whose atoms fit the program's unsigned 64-bit amounts; the upper bound of an amount field with no other limit. */
export const MAX_USDC_AMOUNT = Number(U64_MAX / USDC);

/** Value for a datetime-local input in the viewer's time zone; empty for zero (not set). */
export function toDateTimeInput(seconds: bigint): string {
  if (seconds === 0n) return "";
  const date = new Date(Number(seconds) * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** Unix seconds from a datetime-local value read in the viewer's time zone; zero when empty. */
export const fromDateTimeInput = (value: string): bigint => (value ? BigInt(Math.floor(new Date(value).getTime() / 1000)) : 0n);

/** A day for grouping history: "Today", "Yesterday", else the weekday and date in the viewer's time zone. */
export function formatDay(ms: number): string {
  const day = new Date(ms).toDateString();
  const now = new Date();
  if (day === now.toDateString()) return "Today";
  if (day === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", ...(new Date(ms).getFullYear() !== now.getFullYear() && { year: "numeric" }) });
}

/** The time of day in the viewer's time zone, such as 1:53 PM. */
export const formatTime = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** An on-chain Unix time in seconds as a date and time in the viewer's locale and time zone. */
export function formatDate(seconds: bigint): string {
  return new Date(Number(seconds) * 1000).toLocaleString();
}
