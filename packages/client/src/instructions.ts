import {
  AccountRole,
  getAddressEncoder,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  EMBER_PROGRAM_ID,
  EMBER_STATE,
  EMBER_VAULT,
  HAWKEYE_PROGRAM_ID,
  JUPITER_LEND_PROGRAM_ID,
  JUPITER_LIQUIDITY_PROGRAM_ID,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TAG,
  TOKEN_PROGRAM_ID,
  I64_MAX,
  I64_MIN,
  U16_MAX,
  U32_MAX,
  U64_MAX,
  U8_MAX,
  UNLIQ_PERMISSION_BITS,
  ZERO_ADDRESS,
} from "./constants";
import type { UnliqMarkets } from "./markets";
import { associatedTokenAddress, configAddress, guardAddress, ledgerAddress, phoenixPermissionAddress, phoenixTraderAddress, programDataAddress, unitAddress } from "./pda";

/** A wallet that signs (attached so Kit collects its signature) or a bare address. */
type Party = Address | TransactionSigner;

type Meta = AccountMeta | AccountSignerMeta;

const addressOf = (party: Party): Address => (typeof party === "string" ? party : party.address);

const readonly = (address: Address): Meta => ({ address, role: AccountRole.READONLY });
const writable = (address: Address): Meta => ({ address, role: AccountRole.WRITABLE });

function signer(party: Party, isWritable: boolean): Meta {
  const role = isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER;
  if (typeof party === "string") {
    return { address: party, role };
  }
  return { address: party.address, role, signer: party } as AccountSignerMeta;
}

/** Throws a RangeError unless `value` is within `min` and `max`, and a whole number when it is not a bigint. */
function requireInRange<T extends number | bigint>(value: T, min: T, max: T, field: string): T {
  if (value < min || value > max || (typeof value === "number" && !Number.isInteger(value))) throw new RangeError(`${value} does not fit ${field} field.`);
  return value;
}

/** Little-endian instruction fields. Each throws a RangeError for a value outside its range instead of wrapping it. */
const u8 = (value: number) => Uint8Array.of(requireInRange(value, 0, U8_MAX, "an unsigned 8-bit"));
function u16(value: number): Uint8Array {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, requireInRange(value, 0, U16_MAX, "an unsigned 16-bit"), true);
  return bytes;
}
function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, requireInRange(value, 0, U32_MAX, "an unsigned 32-bit"), true);
  return bytes;
}
function u64(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, requireInRange(value, 0n, U64_MAX, "an unsigned 64-bit"), true);
  return bytes;
}
function i64(value: bigint): Uint8Array {
  requireInRange(value, I64_MIN, I64_MAX, "a signed 64-bit");
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigInt64(0, value, true);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const encodeAddress = (address: Address) => new Uint8Array(getAddressEncoder().encode(address));

/** Accounts derived from the owner's wallet. */
export async function ownerAccounts(markets: UnliqMarkets, owner: Address) {
  const guard = await guardAddress(markets.programId, owner);
  return {
    ledger: await ledgerAddress(markets.programId, owner),
    guard,
    guardUsdc: await associatedTokenAddress(guard, markets.jupiter.usdcMint),
    guardJl: await associatedTokenAddress(guard, markets.jupiter.fTokenMint),
    guardCanonical: await associatedTokenAddress(guard, markets.phoenix.canonicalMint),
    permission: await phoenixPermissionAddress(owner, guard),
    crossTrader: await phoenixTraderAddress(owner, 0),
  };
}

function jupiterMetas(markets: UnliqMarkets, guardJl: Address): Meta[] {
  const jupiter = markets.jupiter;
  return [
    readonly(JUPITER_LEND_PROGRAM_ID),
    writable(guardJl),
    readonly(jupiter.lendingAdmin),
    writable(jupiter.lending),
    writable(jupiter.fTokenMint),
    writable(jupiter.supplyTokenReserves),
    writable(jupiter.supplyPosition),
    readonly(jupiter.rateModel),
    writable(jupiter.vault),
    writable(jupiter.claimAccount),
    writable(jupiter.liquidity),
    readonly(JUPITER_LIQUIDITY_PROGRAM_ID),
    readonly(jupiter.rewardsRateModel),
    readonly(ASSOCIATED_TOKEN_PROGRAM_ID),
    readonly(SYSTEM_PROGRAM_ID),
  ];
}

const instruction = (programAddress: Address, accounts: Meta[], data: Uint8Array): Instruction => ({ programAddress, accounts, data });

export async function initConfigInstruction(markets: UnliqMarkets, authority: Party, treasuryUsdc: Address): Promise<Instruction> {
  return instruction(
    markets.programId,
    [
      signer(authority, true),
      writable(await configAddress(markets.programId)),
      readonly(await programDataAddress(markets.programId)),
      readonly(treasuryUsdc),
      readonly(SYSTEM_PROGRAM_ID),
    ],
    u8(TAG.INIT_CONFIG),
  );
}

export async function initLedgerInstruction(markets: UnliqMarkets, owner: Party): Promise<Instruction> {
  const accounts = await ownerAccounts(markets, addressOf(owner));
  return instruction(
    markets.programId,
    [
      signer(owner, true),
      writable(await configAddress(markets.programId)),
      writable(accounts.ledger),
      readonly(accounts.guard),
      writable(accounts.guardUsdc),
      writable(accounts.guardJl),
      writable(accounts.guardCanonical),
      readonly(markets.jupiter.usdcMint),
      readonly(markets.jupiter.fTokenMint),
      readonly(markets.phoenix.canonicalMint),
      readonly(EMBER_STATE),
      readonly(PHOENIX_GLOBAL_CONFIG),
      readonly(markets.jupiter.lending),
      readonly(SYSTEM_PROGRAM_ID),
      readonly(TOKEN_PROGRAM_ID),
      readonly(ASSOCIATED_TOKEN_PROGRAM_ID),
    ],
    u8(TAG.INIT_LEDGER),
  );
}

async function reserveTransfer(markets: UnliqMarkets, tag: number, owner: Party, ownerUsdc: Address, treasuryUsdc: Address, payload: Uint8Array): Promise<Instruction> {
  const accounts = await ownerAccounts(markets, addressOf(owner));
  return instruction(
    markets.programId,
    [
      signer(owner, false),
      writable(accounts.ledger),
      writable(ownerUsdc),
      readonly(await configAddress(markets.programId)),
      writable(treasuryUsdc),
      writable(accounts.guard),
      writable(accounts.guardUsdc),
      readonly(markets.jupiter.usdcMint),
      readonly(TOKEN_PROGRAM_ID),
      ...jupiterMetas(markets, accounts.guardJl),
    ],
    concat(u8(tag), payload),
  );
}

export function depositInstruction(markets: UnliqMarkets, params: { owner: Party; ownerUsdc: Address; treasuryUsdc: Address; amount: bigint; escrow: bigint }): Promise<Instruction> {
  return reserveTransfer(markets, TAG.DEPOSIT, params.owner, params.ownerUsdc, params.treasuryUsdc, concat(u64(params.amount), u64(params.escrow)));
}

export function withdrawInstruction(markets: UnliqMarkets, params: { owner: Party; ownerUsdc: Address; treasuryUsdc: Address; amount: bigint; escrow: bigint }): Promise<Instruction> {
  return reserveTransfer(markets, TAG.WITHDRAW, params.owner, params.ownerUsdc, params.treasuryUsdc, concat(u64(params.amount), u64(params.escrow)));
}

/** Associated Token Program `CreateIdempotent`: creates `account` (the ATA of `owner` for `mint`) if missing, paid by `payer`. */
export function createAssociatedTokenAccountInstruction(payer: Party, account: Address, owner: Address, mint: Address): Instruction {
  return instruction(
    ASSOCIATED_TOKEN_PROGRAM_ID,
    [signer(payer, true), writable(account), readonly(owner), readonly(mint), readonly(SYSTEM_PROGRAM_ID), readonly(TOKEN_PROGRAM_ID)],
    u8(1),
  );
}

/** The owner's cross-account unit (subaccount 0), which rescue, lock, sweep and relend pass whether or not it exists, so the
program keeps its record in step with money they move out of or into the cross account. */
const crossUnit = async (markets: UnliqMarkets, owner: Address) => writable(await unitAddress(markets.programId, owner, 0));

/** `relend`: the program withdraws `amount` from the owner's Phoenix cross account, unwraps it through Ember and deposits what
arrived into the reserve, refusing a withdrawal Phoenix only queued. Account order matches `programs/unliq/src/instructions/relend.rs`. */
export async function relendInstruction(markets: UnliqMarkets, params: { owner: Party; amount: bigint }): Promise<Instruction> {
  const owner = addressOf(params.owner);
  const accounts = await ownerAccounts(markets, owner);
  const phoenix = markets.phoenix;
  return instruction(
    markets.programId,
    [
      signer(params.owner, false),
      writable(accounts.ledger),
      writable(await associatedTokenAddress(owner, markets.jupiter.usdcMint)),
      writable(await associatedTokenAddress(owner, phoenix.canonicalMint)),
      writable(accounts.guard),
      writable(accounts.guardUsdc),
      readonly(markets.jupiter.usdcMint),
      writable(phoenix.canonicalMint),
      readonly(TOKEN_PROGRAM_ID),
      writable(accounts.crossTrader),
      await crossUnit(markets, owner),
      readonly(PHOENIX_PROGRAM_ID),
      readonly(PHOENIX_LOG_AUTHORITY),
      writable(PHOENIX_GLOBAL_CONFIG),
      writable(phoenix.perpAssetMap),
      writable(phoenix.globalVault),
      writable(phoenix.withdrawQueue),
      readonly(EMBER_PROGRAM_ID),
      readonly(EMBER_STATE),
      writable(EMBER_VAULT),
      ...jupiterMetas(markets, accounts.guardJl),
      ...phoenix.globalTraderIndex.map(writable),
      ...phoenix.activeTraderBuffer.map(writable),
    ],
    concat(u8(TAG.RELEND), u8(phoenix.globalTraderIndex.length), u8(phoenix.activeTraderBuffer.length), u64(params.amount)),
  );
}

/** Re-lend as a wallet sends it: the owner's Phoenix-token and USDC accounts are created if missing, then `relend`. */
export async function relendInstructions(markets: UnliqMarkets, params: { owner: Party; amount: bigint }): Promise<Instruction[]> {
  const owner = addressOf(params.owner);
  return [
    createAssociatedTokenAccountInstruction(params.owner, await associatedTokenAddress(owner, markets.phoenix.canonicalMint), owner, markets.phoenix.canonicalMint),
    createAssociatedTokenAccountInstruction(params.owner, await associatedTokenAddress(owner, markets.jupiter.usdcMint), owner, markets.jupiter.usdcMint),
    await relendInstruction(markets, params),
  ];
}

/** `pyth` is the sweep-veto feed and the Phoenix asset id it prices; omit it to turn the veto off. */
export async function setUnitInstruction(markets: UnliqMarkets, params: { owner: Party; subaccount: number; cap: bigint; pin: bigint; pyth?: { feed: Address; assetId: number } }): Promise<Instruction> {
  const owner = addressOf(params.owner);
  const accounts = await ownerAccounts(markets, owner);
  return instruction(
    markets.programId,
    [
      signer(params.owner, true),
      writable(accounts.ledger),
      writable(await unitAddress(markets.programId, owner, params.subaccount)),
      readonly(accounts.guardUsdc),
      readonly(accounts.guardJl),
      readonly(markets.jupiter.lending),
      readonly(SYSTEM_PROGRAM_ID),
    ],
    concat(u8(TAG.SET_UNIT), u8(params.subaccount), u64(params.cap), u64(params.pin), encodeAddress(params.pyth?.feed ?? ZERO_ADDRESS), u32(params.pyth?.assetId ?? 0)),
  );
}

export type Policy = {
  armScore: number;
  triggerScore: number;
  targetScore: number;
  lendShareBps: number;
  sweepWindowSecs: number;
  earlyTrigger: boolean;
  lockHours: number;
  crossAllowance: bigint;
  /** Weekly loss limit in USDC atoms; zero is off. */
  weeklyLimit: bigint;
  /** Storm Mode event window in unix seconds; both zero is none. */
  stormStartTs: bigint;
  stormEndTs: bigint;
};

export async function setPolicyInstruction(markets: UnliqMarkets, owner: Party, policy: Policy): Promise<Instruction> {
  const accounts = await ownerAccounts(markets, addressOf(owner));
  return instruction(
    markets.programId,
    [signer(owner, false), writable(accounts.ledger)],
    concat(
      u8(TAG.SET_POLICY),
      u16(policy.armScore),
      u16(policy.triggerScore),
      u16(policy.targetScore),
      u16(policy.lendShareBps),
      u32(policy.sweepWindowSecs),
      u8(policy.earlyTrigger ? 1 : 0),
      u8(policy.lockHours),
      u64(policy.crossAllowance),
      u64(policy.weeklyLimit),
      i64(policy.stormStartTs),
      i64(policy.stormEndTs),
    ),
  );
}

/** `close_unit` signed by `authority`: the owner, or the upgrade authority at shutdown. The rent goes to the owner. */
export async function closeUnitInstruction(markets: UnliqMarkets, owner: Party, subaccount: number, authority: Party = owner): Promise<Instruction> {
  const ownerAddress = addressOf(owner);
  const accounts = await ownerAccounts(markets, ownerAddress);
  return instruction(
    markets.programId,
    [
      signer(authority, true),
      writable(ownerAddress),
      writable(accounts.ledger),
      writable(await unitAddress(markets.programId, ownerAddress, subaccount)),
      readonly(await programDataAddress(markets.programId)),
    ],
    u8(TAG.CLOSE_UNIT),
  );
}

/** `close_ledger` signed by `authority`: the owner, or the upgrade authority at shutdown. The reserve goes to the owner's USDC
account, created if missing with the ledger's rent repaying the signer, and the rest of the rent to the owner's wallet. */
export async function closeLedgerInstruction(
  markets: UnliqMarkets,
  params: { authority: Party; owner: Address; ownerUsdc: Address; treasuryUsdc: Address },
): Promise<Instruction> {
  const accounts = await ownerAccounts(markets, params.owner);
  return instruction(
    markets.programId,
    [
      signer(params.authority, true),
      writable(params.owner),
      writable(params.ownerUsdc),
      writable(await configAddress(markets.programId)),
      writable(params.treasuryUsdc),
      readonly(await programDataAddress(markets.programId)),
      writable(accounts.ledger),
      writable(accounts.guard),
      writable(accounts.guardUsdc),
      writable(accounts.guardCanonical),
      readonly(markets.jupiter.usdcMint),
      writable(markets.phoenix.canonicalMint),
      readonly(TOKEN_PROGRAM_ID),
      readonly(EMBER_PROGRAM_ID),
      readonly(EMBER_STATE),
      writable(EMBER_VAULT),
      ...jupiterMetas(markets, accounts.guardJl),
    ],
    u8(TAG.CLOSE_LEDGER),
  );
}

/** `close_config`, signed by the upgrade authority, which receives the rent. Without `force` it is refused while any ledger is
open; with `force` it closes anyway, so a ledger that cannot close never keeps the deployer's rent locked. */
export async function closeConfigInstruction(markets: UnliqMarkets, authority: Party, force: boolean): Promise<Instruction> {
  return instruction(
    markets.programId,
    [signer(authority, true), writable(await configAddress(markets.programId)), readonly(await programDataAddress(markets.programId))],
    concat(u8(TAG.CLOSE_CONFIG), u8(force ? 1 : 0)),
  );
}

export type KeeperTarget = { keeper: Party; keeperUsdc: Address; owner: Address; subaccount: number };

/** Builds a keeper instruction: the shared account prefix, instruction-specific `extras`, then Phoenix's arena accounts. Data is
the tag, the two arena counts, then `payload`. */
async function keeperInstruction(markets: UnliqMarkets, tag: number, target: KeeperTarget, extras: Meta[], payload: Uint8Array): Promise<Instruction> {
  const accounts = await ownerAccounts(markets, target.owner);
  const phoenix = markets.phoenix;
  return instruction(
    markets.programId,
    [
      signer(target.keeper, true),
      writable(target.keeperUsdc),
      writable(accounts.ledger),
      writable(await unitAddress(markets.programId, target.owner, target.subaccount)),
      writable(accounts.guard),
      writable(accounts.guardUsdc),
      writable(accounts.guardCanonical),
      writable(await phoenixTraderAddress(target.owner, target.subaccount)),
      writable(accounts.crossTrader),
      writable(accounts.permission),
      writable(phoenix.globalVault),
      readonly(markets.jupiter.usdcMint),
      writable(phoenix.canonicalMint),
      readonly(TOKEN_PROGRAM_ID),
      readonly(EMBER_PROGRAM_ID),
      readonly(EMBER_STATE),
      writable(EMBER_VAULT),
      readonly(HAWKEYE_PROGRAM_ID),
      readonly(PHOENIX_PROGRAM_ID),
      readonly(PHOENIX_LOG_AUTHORITY),
      writable(PHOENIX_GLOBAL_CONFIG),
      writable(phoenix.perpAssetMap),
      ...jupiterMetas(markets, accounts.guardJl),
      ...extras,
      ...phoenix.globalTraderIndex.map(writable),
      ...phoenix.activeTraderBuffer.map(writable),
    ],
    concat(u8(tag), u8(phoenix.globalTraderIndex.length), u8(phoenix.activeTraderBuffer.length), payload),
  );
}

function assetPayload(assetIds: readonly number[]): Uint8Array {
  return concat(u8(assetIds.length), ...assetIds.map(u32));
}

export const armInstruction = (markets: UnliqMarkets, target: KeeperTarget) => keeperInstruction(markets, TAG.ARM, target, [], new Uint8Array());

export const rescueInstruction = async (markets: UnliqMarkets, target: KeeperTarget) =>
  keeperInstruction(markets, TAG.RESCUE, target, [await crossUnit(markets, target.owner)], new Uint8Array());

/** `observe` reads margin and moves no money, so it takes the smaller account list in `ObserveContext::parse`. */
export async function observeInstruction(markets: UnliqMarkets, target: KeeperTarget, assetIds: readonly number[]): Promise<Instruction> {
  const accounts = await ownerAccounts(markets, target.owner);
  const phoenix = markets.phoenix;
  return instruction(
    markets.programId,
    [
      signer(target.keeper, true),
      readonly(target.keeperUsdc),
      writable(accounts.ledger),
      writable(await unitAddress(markets.programId, target.owner, target.subaccount)),
      readonly(await phoenixTraderAddress(target.owner, target.subaccount)),
      readonly(HAWKEYE_PROGRAM_ID),
      readonly(PHOENIX_PROGRAM_ID),
      readonly(PHOENIX_LOG_AUTHORITY),
      readonly(PHOENIX_GLOBAL_CONFIG),
      readonly(phoenix.perpAssetMap),
      ...phoenix.globalTraderIndex.map(readonly),
      ...phoenix.activeTraderBuffer.map(readonly),
    ],
    concat(u8(TAG.OBSERVE), u8(phoenix.globalTraderIndex.length), u8(phoenix.activeTraderBuffer.length), assetPayload(assetIds)),
  );
}

/** `sweep` of `target`'s unit: `pythFeed` is the unit's registered feed (`ZERO_ADDRESS` when none) and `windowKeeperUsdc` the keeper
recorded with its safe window. */
export async function sweepInstruction(
  markets: UnliqMarkets,
  target: KeeperTarget,
  params: { treasuryUsdc: Address; pythFeed: Address; windowKeeperUsdc: Address; targetLeverageBps: bigint },
): Promise<Instruction> {
  const extras = [
    readonly(await configAddress(markets.programId)),
    writable(params.treasuryUsdc),
    readonly(params.pythFeed),
    writable(params.windowKeeperUsdc),
    await crossUnit(markets, target.owner),
  ];
  return keeperInstruction(markets, TAG.SWEEP, target, extras, u64(params.targetLeverageBps));
}

export const lockClosedPeriodInstruction = async (markets: UnliqMarkets, target: KeeperTarget, assetIds: readonly number[]) =>
  keeperInstruction(markets, TAG.LOCK_CLOSED_PERIOD, target, [await crossUnit(markets, target.owner)], assetPayload(assetIds));

const CREATE_PERMISSION = Uint8Array.of(190, 182, 26, 164, 156, 221, 8, 0);
const SET_PERMISSION = Uint8Array.of(70, 126, 41, 194, 245, 189, 128, 8);

/** Phoenix `CreatePermission` + `SetPermission`: the owner lets Unliq's guard deposit and act as a secondary position authority. */
export async function grantPermissionInstructions(markets: UnliqMarkets, owner: Party, expiresAt: bigint, actions: bigint): Promise<Instruction[]> {
  const ownerAddress = addressOf(owner);
  const accounts = await ownerAccounts(markets, ownerAddress);
  const create = instruction(
    PHOENIX_PROGRAM_ID,
    [readonly(PHOENIX_PROGRAM_ID), readonly(PHOENIX_LOG_AUTHORITY), signer(owner, true), writable(accounts.permission), readonly(ownerAddress), readonly(accounts.guard), readonly(SYSTEM_PROGRAM_ID)],
    CREATE_PERMISSION,
  );
  return [create, await setPermissionInstruction(markets, owner, UNLIQ_PERMISSION_BITS, expiresAt, actions)];
}

/** Phoenix `SetPermission` on the existing grant; zero bits revokes it. Expiry and action count are Borsh `Option<i64>`. */
export async function setPermissionInstruction(markets: UnliqMarkets, owner: Party, bits: bigint, expiresAt: bigint | null, actions: bigint | null): Promise<Instruction> {
  const ownerAddress = addressOf(owner);
  const accounts = await ownerAccounts(markets, ownerAddress);
  const option = (value: bigint | null) => (value === null ? u8(0) : concat(u8(1), i64(value)));
  return instruction(
    PHOENIX_PROGRAM_ID,
    [readonly(PHOENIX_PROGRAM_ID), readonly(PHOENIX_LOG_AUTHORITY), writable(accounts.permission), signer(owner, false), readonly(accounts.guard)],
    concat(SET_PERMISSION, u64(bits), option(expiresAt), option(actions)),
  );
}
