/** Unliq's market accounts and Phoenix's markets, read from Phoenix's exchange snapshot and its on-chain PerpAssetMap. */

import { address, type Address } from "@solana/kit";
import { createPhoenixClient, decodePerpAssetMap, type PhoenixClient } from "@ellipsis-labs/rise";

import { accountBytes } from "./accounts";
import { MAINNET_JUPITER_USDC } from "./constants";
import type { UnliqRpc } from "./rpc";

type JupiterMarket = {
  usdcMint: Address;
  lendingAdmin: Address;
  lending: Address;
  fTokenMint: Address;
  supplyTokenReserves: Address;
  supplyPosition: Address;
  rateModel: Address;
  vault: Address;
  claimAccount: Address;
  liquidity: Address;
  rewardsRateModel: Address;
};

/** Phoenix accounts that do not depend on the owner, read from Phoenix's exchange snapshot by `loadMarkets`. */
type PhoenixExchangeAccounts = {
  canonicalMint: Address;
  globalVault: Address;
  perpAssetMap: Address;
  withdrawQueue: Address;
  globalTraderIndex: readonly Address[];
  activeTraderBuffer: readonly Address[];
};

export type UnliqMarkets = {
  programId: Address;
  jupiter: JupiterMarket;
  phoenix: PhoenixExchangeAccounts;
};

export type PhoenixMarketInfo = {
  symbol: string;
  assetId: number;
  isolatedOnly: boolean;
  /** Phoenix's own logo for the market (an https URL on its CDN), or null when Phoenix lists none. */
  logoUri: string | null;
};

/** Keeps only https URLs, so an image address from the API can never be a script or a plain-http request. */
function httpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** Unliq's market configuration built from Phoenix's live exchange snapshot and Jupiter Lend's mainnet USDC market. */
async function loadMarkets(phoenix: PhoenixClient, programId: Address): Promise<{ markets: UnliqMarkets; perps: PhoenixMarketInfo[] }> {
  const jupiter: JupiterMarket = MAINNET_JUPITER_USDC;
  const snapshot = await phoenix.exchange.ready();
  const exchange = snapshot.exchange;
  if (address(exchange.usdcMint) !== jupiter.usdcMint) {
    throw new Error(`Phoenix collateral is ${exchange.usdcMint}, but the Jupiter Lend market is for ${jupiter.usdcMint}`);
  }
  return {
    markets: {
      programId,
      jupiter,
      phoenix: {
        canonicalMint: address(exchange.canonicalMint),
        globalVault: address(exchange.globalVault),
        perpAssetMap: address(exchange.perpAssetMap),
        withdrawQueue: address(exchange.withdrawQueue),
        globalTraderIndex: exchange.globalTraderIndex.map((key) => address(key)),
        activeTraderBuffer: exchange.activeTraderBuffer.map((key) => address(key)),
      },
    },
    perps: snapshot.markets.map((market) => ({
      symbol: market.symbol,
      assetId: market.assetId,
      isolatedOnly: market.isolatedOnly,
      logoUri: httpsUrl(market.metadata?.logoUri),
    })),
  };
}

/** `afterHours` and `reopen` are Phoenix's commodity session flags, read as the program reads them (`external.rs`). */
type LivePerpAsset = { afterHours: boolean; reopen: boolean; tickSize: bigint; baseLotDecimals: number };

/** Session flags and price units per asset id, decoded from Phoenix's on-chain PerpAssetMap account (the cached snapshot may be
stale). Pass `perpAssetMapData` when the account was read in a batch; `perpAssetMap` is `markets.phoenix.perpAssetMap`. */
export async function livePerpAssets(rpc: UnliqRpc, perpAssetMap: Address, perpAssetMapData?: Uint8Array | null): Promise<Map<number, LivePerpAsset>> {
  const bytes = perpAssetMapData !== undefined ? perpAssetMapData : await accountBytes(rpc, perpAssetMap);
  if (!bytes) throw new Error(`Phoenix's perp asset map ${perpAssetMap} was not found`);
  const map = decodePerpAssetMap(bytes);
  return new Map(
    map.metadata.entries.map(({ value }) => [
      value.staticMarketParams.assetId,
      {
        afterHours: value.assetFlags.isCommoditiesAfterHours,
        reopen: value.assetFlags.isCommoditiesReopen,
        tickSize: value.staticMarketParams.tickSize,
        baseLotDecimals: value.staticMarketParams.baseLotDecimals,
      },
    ]),
  );
}

/** Every asset in the live on-chain PerpAssetMap with its session flags, the lookup `readSubaccountRisk` takes; `perps` only names
them, so a market listed after `perps` was loaded still gets its real session flags. */
export function marketLookups(perps: readonly { symbol: string; assetId: number }[], live: ReadonlyMap<number, LivePerpAsset>) {
  const symbols = new Map(perps.map((perp) => [perp.assetId, perp.symbol]));
  return [...live].map(([assetId, asset]) => ({ symbol: symbols.get(assetId) ?? `asset ${assetId}`, assetId, afterHours: asset.afterHours, reopen: asset.reopen }));
}

/** Phoenix's SDK client for its HTTP API and exchange snapshot. Chain reads go through `createUnliqRpc` instead: the SDK's own RPC
client has no timeout or retry. A WebSocket and the SDK's endless 5 s RPC polling (its fallback when Phoenix's API fails) stay off. */
function createPhoenixReader(rpcUrl: string): PhoenixClient {
  return createPhoenixClient({ rpcUrl, ws: false, exchangeMetadata: { rpc: { pollIntervalMs: 0 } } });
}

/** Phoenix's market setup (markets and arena accounts) and the reader it came from. */
export type PhoenixVenue = { phoenix: PhoenixClient; markets: UnliqMarkets; perps: PhoenixMarketInfo[] };

/** How often a long-running service loads Phoenix's market setup again, so a Phoenix change (new markets or arena accounts) never
needs a restart; after a failed load it tries again at most once per `MARKETS_RETRY_MS`. */
export const MARKETS_RELOAD_MS = 10 * 60_000;
export const MARKETS_RETRY_MS = 60_000;
/** Longest wait for one load of the setup; the SDK's loader has no timeout of its own. */
const MARKETS_LOAD_TIMEOUT_MS = 30_000;

/** Loads Phoenix's market setup with a fresh reader, since a reader's `exchange.ready()` resolves only once; fails after
`MARKETS_LOAD_TIMEOUT_MS`. A reload replaces the whole venue, and a caller that fails to reload keeps its last good copy. */
export async function loadPhoenixVenue(rpcUrl: string, programId: Address): Promise<PhoenixVenue> {
  const phoenix = createPhoenixReader(rpcUrl);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Phoenix's market setup did not load within ${MARKETS_LOAD_TIMEOUT_MS / 1000} s`)), MARKETS_LOAD_TIMEOUT_MS);
  });
  try {
    const { markets, perps } = await Promise.race([loadMarkets(phoenix, programId), timeout]);
    return { phoenix, markets, perps };
  } finally {
    clearTimeout(timer);
  }
}

/** Price in USD for a tick count: ticks × tick size quote lots per base lot, scaled by 10^(base lot decimals − 6 USDC decimals). */
export function ticksToUsd(ticks: bigint, asset: LivePerpAsset): number {
  return (Number(ticks * asset.tickSize) * 10 ** asset.baseLotDecimals) / 1e6;
}
