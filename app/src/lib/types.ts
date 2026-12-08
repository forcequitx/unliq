import type { Config, Ledger, LedgerEventRecord, PhoenixPermission, SubaccountRisk, Unit, WeeklyReport } from "@unliq/client";

export type PositionView = {
  assetId: number;
  symbol: string;
  baseUnits: number;
  markUsd: number | null;
  positionValueUsd: number;
  liquidationNowUsd: number | null;
  /** Liquidation price with the most the reserve can put in now. */
  liquidationBestUsd: number | null;
  /** Liquidation price assuming every other protected position draws its full cap first. */
  liquidationGuaranteedUsd: number | null;
  afterHours: boolean;
};

export type SubaccountView = {
  index: number;
  risk: SubaccountRisk;
  unit: Unit | null;
  /** "on" with a limit above 0 and an active Phoenix grant; "paused" with such a limit but no active grant, so the guard cannot
  deposit; "off" without a limit or with a limit of 0. */
  protection: "on" | "paused" | "off";
  /** What a rescue could put in now; null unless protection is on, as are the positions' with-Unliq liquidation prices. */
  draws: { best: bigint; guaranteed: bigint } | null;
  positions: PositionView[];
};

export type AppState = {
  programId: string;
  programDeployed: boolean;
  config: Config | null;
  owner: string;
  ownerUsdc: string;
  walletUsdc: bigint;
  ledger: Ledger | null;
  units: Unit[];
  /** `lendWithdrawable` is what Jupiter Lend can pay out right now (its vault's USDC, capped by the market's withdrawal limit), shared
  by all its lenders; `uncoveredFees` is owed fees the idle USDC cannot pay, which a withdrawal first takes from Jupiter Lend. */
  reserve: { instant: bigint; lend: bigint; value: bigint; lendWithdrawable: bigint; uncoveredFees: bigint };
  subaccounts: SubaccountView[];
  permission: PhoenixPermission | null;
  events: LedgerEventRecord[];
  nowSecs: number;
};

/** The last 7 days of a ledger's events, summed; `complete` is false when older transactions were not read. */
export type ReportResponse = { report: WeeklyReport; complete: boolean };
