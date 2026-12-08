/** Plain-text Telegram messages: liquidation warnings, weekly reports and command replies. */

import { SCORE_SCALE, formatUsdc, type WeeklyReport } from "@unliq/client";

import { ALERT_LEVELS } from "./levels";

export type PositionLine = { symbol: string; long: boolean; markUsd: number | null; liquidationUsd: number | null };

const usd = (value: number) => `$${value.toLocaleString("en-US", { maximumFractionDigits: value >= 100 ? 0 : 4 })}`;
export const shortWallet = (wallet: string) => `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;

function positionLine(position: PositionLine): string {
  const side = position.long ? "long" : "short";
  if (position.markUsd === null) return `${position.symbol} ${side}: price unavailable.`;
  if (position.liquidationUsd === null) return `${position.symbol} ${side}: Phoenix reports no liquidation price.`;
  const distance = (Math.abs(position.markUsd - position.liquidationUsd) / position.markUsd) * 100;
  return `${position.symbol} ${side}: price ${usd(position.markUsd)}, liquidation ${usd(position.liquidationUsd)} (${distance.toFixed(1)}% away).`;
}

export function alertMessage(input: {
  wallet: string;
  subaccount: number;
  level: number;
  score: bigint | null;
  positions: PositionLine[];
  protectedByUnliq: boolean;
  appUrl: string;
}): string {
  const name = ALERT_LEVELS[Math.min(input.level, ALERT_LEVELS.length) - 1]?.name ?? "Watch";
  const account = input.subaccount === 0 ? "cross account" : `subaccount ${input.subaccount}`;
  const score = input.score === null ? "has no collateral left" : `is at score ${input.score}`;
  return [
    `${name}: your Phoenix ${account} on wallet ${shortWallet(input.wallet)} ${score}. Phoenix liquidates at ${SCORE_SCALE}.`,
    ...input.positions.map(positionLine),
    input.protectedByUnliq
      ? "Unliq protects this account and rescues it from your reserve when it reaches your rescue score."
      : "Unliq does not protect this account. To keep it safe, add margin on Phoenix or attach an Unliq reserve.",
    `${input.appUrl}/app`,
  ].join("\n");
}

export function weeklyMessage(wallet: string, report: WeeklyReport, complete: boolean, appUrl: string): string {
  const rescues = report.rescues === 1 ? "1 rescue" : `${report.rescues} rescues`;
  const locks = report.locks === 1 ? "1 closed-period lock" : `${report.locks} closed-period locks`;
  return [
    `Your Unliq week for wallet ${shortWallet(wallet)}:`,
    `${rescues} added ${formatUsdc(report.rescued)} USDC to your positions.`,
    `${formatUsdc(report.returned)} USDC came back to your cross account, and ${formatUsdc(report.lost)} USDC did not come back from closed positions.`,
    `Fees and keeper tips came to ${formatUsdc(report.fees + report.keeperTips)} USDC.`,
    `Unliq made ${locks} (${formatUsdc(report.locked)} USDC).`,
    ...(complete ? [] : ["This wallet had more transactions than one report reads, so the oldest were left out."]),
    `Download the full history as CSV in the app: ${appUrl}/app`,
  ].join("\n");
}

export const HELP_MESSAGE = [
  "I warn you on Telegram when a Phoenix position gets close to liquidation, and send a weekly Unliq report if the wallet has a reserve.",
  "Send /watch followed by a wallet address to watch it.",
  "Send /unwatch followed by a wallet address to stop watching it.",
  "Send /list to see the wallets you watch, and /stop to stop everything.",
  "I only read public on-chain data. I never ask for keys or signatures.",
].join("\n");
