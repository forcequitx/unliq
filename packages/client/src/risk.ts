import {
  HAWKEYE_PROGRAM_ADDRESS,
  HAWKEYE_RETURN_LABELS,
  HAWKEYE_SIMULATION_COMPUTE_UNIT_LIMIT,
  buildHawkeyeViewLiquidationPriceIx,
  buildHawkeyeViewMarginForAssetIx,
  buildHawkeyeViewMarginIx,
  decodeHawkeyeReturnData,
  decodeTrader,
  encodeHawkeyeSimulationTransaction,
  type PhoenixClient,
} from "@ellipsis-labs/rise";
import type { Address, Base64EncodedWireTransaction, Blockhash, Instruction } from "@solana/kit";

import { accountBytes, base64AccountData } from "./accounts";
import { score } from "./reserve";
import type { UnliqRpc } from "./rpc";

type PositionRisk = {
  assetId: number;
  symbol: string;
  baseLots: bigint;
  markPriceTicks: bigint;
  maintenance: bigint;
  positionValue: bigint;
  /** Phoenix's commodity after-hours session: the only session `lock_closed_period` accepts. */
  afterHours: boolean;
  /** Phoenix's commodity reopening session; with `afterHours`, a closed session in which `observe` opens no safe window. */
  reopen: boolean;
  /** Phoenix's static liquidation price in ticks, from Hawkeye; null when Hawkeye reports none. */
  liquidationPriceTicks: bigint | null;
};

export type SubaccountRisk = {
  exists: boolean;
  effectiveCollateral: bigint;
  maintenance: bigint;
  /** Phoenix cancels risk-increasing orders once effective collateral falls below this. */
  cancelMargin: bigint;
  /** Collateral Phoenix lets the account move out now. */
  withdrawable: bigint;
  score: bigint | null;
  positions: PositionRisk[];
};

type MarketLookup = { symbol: string; assetId: number; afterHours: boolean; reopen: boolean };

/** Assets a trader account holds a non-zero position in, decoded with Phoenix's decoder; null when the account does not exist. */
function heldAssetIds(traderData: Uint8Array | null): number[] | null {
  if (!traderData) return null;
  return decodeTrader(traderData)
    .positions.entries.filter((entry) => entry.value.baseLotPosition !== 0n)
    .map((entry) => Number(entry.key));
}

type HawkeyeTraderAccounts = Parameters<typeof buildHawkeyeViewMarginIx>[0];

/** Phoenix's exchange accounts every Hawkeye view reads, from the SDK's exchange snapshot (Phoenix's API, no RPC). */
async function hawkeyeAccounts(phoenix: PhoenixClient, trader: Address): Promise<HawkeyeTraderAccounts> {
  await phoenix.exchange.ready();
  const exchange = phoenix.exchange.snapshot().exchange;
  return {
    phoenixProgramAddress: exchange.programId,
    globalConfigurationAddress: exchange.globalConfig,
    globalTraderIndex: exchange.globalTraderIndex,
    activeTraderBuffer: exchange.activeTraderBuffer,
    perpAssetMap: exchange.perpAssetMap,
    traderAccount: trader,
  } as HawkeyeTraderAccounts;
}

const BLOCKHASH_TTL_MS = 30_000;
const blockhashes = new WeakMap<UnliqRpc, { value: Promise<{ blockhash: Blockhash; lastValidBlockHeight: bigint }>; at: number }>();

/** A recent blockhash for simulations, fetched once per 30 s per RPC client and shared by concurrent callers; the RPC replaces it
anyway (`replaceRecentBlockhash`). A failed fetch is dropped, so the next caller asks again. */
export function simulationBlockhash(rpc: UnliqRpc) {
  const cached = blockhashes.get(rpc);
  if (cached && Date.now() - cached.at < BLOCKHASH_TTL_MS) return cached.value;
  const entry = { value: rpc.getLatestBlockhash({ commitment: "confirmed" }).send().then(({ value }) => value), at: Date.now() };
  blockhashes.set(rpc, entry);
  entry.value.catch(() => {
    if (blockhashes.get(rpc) === entry) blockhashes.delete(rpc);
  });
  return entry.value;
}

/** Runs one Hawkeye view as Phoenix's SDK does (same transaction), but through Unliq's RPC client with its timeout and retries. */
async function hawkeyeView(rpc: UnliqRpc, instruction: Instruction): Promise<ReturnType<typeof decodeHawkeyeReturnData> | null> {
  const { blockhash, lastValidBlockHeight } = await simulationBlockhash(rpc);
  const wire = encodeHawkeyeSimulationTransaction({ instruction, blockhash, lastValidBlockHeight, computeUnitLimit: HAWKEYE_SIMULATION_COMPUTE_UNIT_LIMIT });
  const { value } = await rpc
    .simulateTransaction(wire as Base64EncodedWireTransaction, { encoding: "base64", commitment: "confirmed", replaceRecentBlockhash: true, sigVerify: false })
    .send();
  const returned = value.returnData;
  if (!returned || returned.programId !== HAWKEYE_PROGRAM_ADDRESS) return null;
  return decodeHawkeyeReturnData(base64AccountData(returned.data));
}

/** The owner's subaccounts with positions, from Phoenix's trader snapshot API, plus `include` (the cross account and any
protected subaccounts), sorted. */
export async function tradedSubaccounts(phoenix: PhoenixClient, owner: Address, include: readonly number[]): Promise<number[]> {
  const indexes = new Set<number>(include);
  const snapshot = await phoenix.api.traders().getTraderStateSnapshot(owner);
  for (const subaccount of snapshot.snapshot.subaccounts) {
    if (subaccount.positions.length > 0) indexes.add(subaccount.subaccountIndex);
  }
  return [...indexes].sort((a, b) => a - b);
}

/** Phoenix's own margin, per-asset and liquidation views of one subaccount, all simulated through Hawkeye over `rpc`. Pass
`traderData` when the trader account was already read (null if it does not exist) to save a request, and `withLiquidationPrices`
false to skip the liquidation views (one simulation per position) when only the score and positions are needed. */
export async function readSubaccountRisk(
  phoenix: PhoenixClient,
  rpc: UnliqRpc,
  trader: Address,
  markets: readonly MarketLookup[],
  traderData?: Uint8Array | null,
  withLiquidationPrices = true,
): Promise<SubaccountRisk> {
  const traderBytes = traderData !== undefined ? traderData : await accountBytes(rpc, trader);
  const assetIds = heldAssetIds(traderBytes);
  if (assetIds === null) {
    return { exists: false, effectiveCollateral: 0n, maintenance: 0n, cancelMargin: 0n, withdrawable: 0n, score: null, positions: [] };
  }
  const accounts = await hawkeyeAccounts(phoenix, trader);
  const margin = await hawkeyeView(rpc, buildHawkeyeViewMarginIx(accounts));
  if (margin?.kind !== HAWKEYE_RETURN_LABELS.margin) {
    throw new Error(`Hawkeye returned no margin view for ${trader}`);
  }
  const positions: PositionRisk[] = [];
  for (const assetId of assetIds) {
    const market = markets.find((candidate) => candidate.assetId === assetId);
    const asset = await hawkeyeView(rpc, buildHawkeyeViewMarginForAssetIx({ ...accounts, assetId }));
    const liquidation = withLiquidationPrices ? await hawkeyeView(rpc, buildHawkeyeViewLiquidationPriceIx({ ...accounts, assetId })) : null;
    /** A held position with no view would make the account look closed to the keeper, so the whole read fails instead. */
    if (asset?.kind !== HAWKEYE_RETURN_LABELS.asset) throw new Error(`Hawkeye returned no view of asset ${assetId} for ${trader}`);
    positions.push({
      assetId,
      symbol: market?.symbol ?? `asset ${assetId}`,
      baseLots: asset.baseLots,
      markPriceTicks: asset.markPriceTicks,
      maintenance: asset.maintenanceMarginQuoteLots,
      positionValue: asset.positionValueQuoteLots,
      afterHours: market?.afterHours ?? false,
      reopen: market?.reopen ?? false,
      liquidationPriceTicks: liquidation?.kind === HAWKEYE_RETURN_LABELS.liquidation && liquidation.liquidationPriceTicks > 0n ? liquidation.liquidationPriceTicks : null,
    });
  }
  return {
    exists: true,
    effectiveCollateral: margin.effectiveCollateralQuoteLots,
    maintenance: margin.maintenanceMarginQuoteLots,
    cancelMargin: margin.cancelMarginQuoteLots,
    withdrawable: margin.withdrawableCollateralQuoteLots,
    score: score(margin.maintenanceMarginQuoteLots, margin.effectiveCollateralQuoteLots),
    positions,
  };
}

/** Liquidation price after adding `depositUsd` to a single-position account. In Phoenix's static equation (losing region) each
dollar moves the price by 1 / (|q| (1 - r)) for a long, 1 / (|q| (1 + r)) for a short; r = maintenance / position value. */
export function liquidationPriceAfterDeposit(liquidationPriceUsd: number, baseUnits: number, maintenanceRate: number, depositUsd: number): number {
  const size = Math.abs(baseUnits);
  if (size === 0) return liquidationPriceUsd;
  return baseUnits > 0 ? liquidationPriceUsd - depositUsd / (size * (1 - maintenanceRate)) : liquidationPriceUsd + depositUsd / (size * (1 + maintenanceRate));
}
