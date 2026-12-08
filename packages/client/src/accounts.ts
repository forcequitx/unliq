/** Account reads over RPC and decoders for the Phoenix, Jupiter Lend and SPL token account fields Unliq uses. */

import { getBase64Decoder, getBase64Encoder, type Address, type Base64EncodedBytes } from "@solana/kit";

import type { AccountKind } from "./layouts";
import type { UnliqRpc } from "./rpc";

/** Bytes of account data an RPC returned with `encoding: "base64"`. In Solana Kit the base64 encoder turns base64 text into bytes. */
export function base64AccountData(accountData: unknown): Uint8Array {
  return Uint8Array.from(getBase64Encoder().encode(Array.isArray(accountData) ? String(accountData[0]) : String(accountData)));
}

/** One account's data, or null when it does not exist. */
export async function accountBytes(rpc: UnliqRpc, key: Address): Promise<Uint8Array | null> {
  const { value } = await rpc.getAccountInfo(key, { encoding: "base64" }).send();
  return value ? base64AccountData(value.data) : null;
}

/** The RPC's limit on accounts per getMultipleAccounts request. */
const MULTIPLE_ACCOUNTS_LIMIT = 100;

/** Many accounts in as few requests as the RPC allows, in the order given: data and whether it is executable, or null. */
export async function multipleAccounts(rpc: UnliqRpc, keys: readonly Address[]): Promise<({ data: Uint8Array; executable: boolean } | null)[]> {
  const out: ({ data: Uint8Array; executable: boolean } | null)[] = [];
  for (let start = 0; start < keys.length; start += MULTIPLE_ACCOUNTS_LIMIT) {
    const { value } = await rpc.getMultipleAccounts(keys.slice(start, start + MULTIPLE_ACCOUNTS_LIMIT), { encoding: "base64" }).send();
    for (const account of value) out.push(account ? { data: base64AccountData(account.data), executable: account.executable } : null);
  }
  return out;
}

/** Every account of one type the program owns, selected by size and type tag. The tag matters: anyone can create an empty account
of the right size owned by the program, and such an account must never reach a decoder or count as open. */
export async function programAccounts(rpc: UnliqRpc, programId: Address, kind: AccountKind) {
  const tag = getBase64Decoder().decode(kind.discriminator) as Base64EncodedBytes;
  const filters = [{ dataSize: BigInt(kind.size) }, { memcmp: { offset: 0n, bytes: tag, encoding: "base64" as const } }];
  const accounts = await rpc.getProgramAccounts(programId, { encoding: "base64", filters }).send();
  return accounts.map((account) => ({ address: account.pubkey, data: base64AccountData(account.account.data) }));
}

/** The amount field of an SPL token account; 0 for data too short to be one. */
export function tokenAccountAmount(data: Uint8Array): bigint {
  return data.length >= 72 ? new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true) : 0n;
}

export type PhoenixPermission = { bits: bigint; expiresAt: bigint; actionsRemaining: bigint };

/** Phoenix `PermissionAccount`: discriminant, authority, user, bump + padding, then permission bits, expiry and action count. */
export function decodePhoenixPermission(permissionData: Uint8Array): PhoenixPermission {
  if (permissionData.length < 104) {
    throw new Error("Not a Phoenix permission account");
  }
  const view = new DataView(permissionData.buffer, permissionData.byteOffset, permissionData.byteLength);
  return { bits: view.getBigUint64(80, true), expiresAt: view.getBigInt64(88, true), actionsRemaining: view.getBigInt64(96, true) };
}

const LENDING_TOKEN_EXCHANGE_PRICE_OFFSET = 115;

/** Jupiter Lend's stored jlUSDC -> USDC exchange price (scaled by 10^12), the value the program uses. */
export function tokenExchangePrice(lendingAccountData: Uint8Array): bigint {
  if (lendingAccountData.length < LENDING_TOKEN_EXCHANGE_PRICE_OFFSET + 8) {
    throw new Error("Not a Jupiter Lend lending account");
  }
  return new DataView(lendingAccountData.buffer, lendingAccountData.byteOffset).getBigUint64(LENDING_TOKEN_EXCHANGE_PRICE_OFFSET, true);
}

const LIQUIDITY_STATUS_OFFSET = 72;
const SUPPLY_POSITION_LEN = 124;
const SUPPLY_POSITION_AMOUNT_OFFSET = 73;
const SUPPLY_POSITION_LIMIT_OFFSET = 81;
const SUPPLY_POSITION_STATUS_OFFSET = 123;

/** USDC Jupiter lets the Lend market withdraw now, read as the program reads it (`jupiter_withdrawable`): zero while Jupiter
Liquidity is locked down or the supply position is paused or unreadable, otherwise the supply above the withdrawal limit. */
export function jupiterWithdrawable(liquidityData: Uint8Array, supplyPositionData: Uint8Array): bigint {
  if (liquidityData.length <= LIQUIDITY_STATUS_OFFSET || supplyPositionData.length !== SUPPLY_POSITION_LEN) return 0n;
  if (liquidityData[LIQUIDITY_STATUS_OFFSET] !== 0 || supplyPositionData[SUPPLY_POSITION_STATUS_OFFSET] !== 0) return 0n;
  const view = new DataView(supplyPositionData.buffer, supplyPositionData.byteOffset, supplyPositionData.byteLength);
  const supply = view.getBigUint64(SUPPLY_POSITION_AMOUNT_OFFSET, true);
  const limit = view.getBigUint64(SUPPLY_POSITION_LIMIT_OFFSET, true);
  return supply > limit ? supply - limit : 0n;
}
