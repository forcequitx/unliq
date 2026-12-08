import {
  address,
  compileTransactionMessage,
  createNoopSigner,
  getTransactionMessageSize,
  getTransactionMessageSizeLimit,
  type AddressesByLookupTableAddress,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_POLICY,
  MAINNET_JUPITER_USDC,
  PERMISSION_ACTIONS,
  UNLIQ_PERMISSION_BITS,
  USDC,
  createUnliqTransactionPlanner,
  depositInstruction,
  grantPermissionInstructions,
  initLedgerInstruction,
  lookupTableAddresses,
  planAction,
  relendInstructions,
  setPermissionInstruction,
  setPolicyInstruction,
  setUnitInstruction,
  withdrawInstruction,
  type TransactionFormat,
  type UnliqMarkets,
} from "../src";

/** Phoenix mainnet accounts as read from its exchange snapshot; sizes depend on these being distinct real addresses. */
const markets: UnliqMarkets = {
  programId: address("8bCeh9Es8bpiyip5GJbKYuAfTMZZuZwVcJg41V5zvqzw"),
  jupiter: MAINNET_JUPITER_USDC,
  phoenix: {
    canonicalMint: address("PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A"),
    globalVault: address("csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu"),
    perpAssetMap: address("2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC"),
    withdrawQueue: address("3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K"),
    globalTraderIndex: [address("HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK")],
    activeTraderBuffer: [address("2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok")],
  },
};
const owner: TransactionSigner = createNoopSigner(address("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"));
const ownerUsdc = address("3emsAVdmGKERbHjmGfQ6oZ1e35dkf5iYcS6U4CPKFVaa");
const treasuryUsdc = address("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
const LOOKUP_TABLE = address("AddressLookupTab1e1111111111111111111111111");

const actions: Record<string, () => Promise<Instruction[]>> = {
  attach: async () => [
    ...(await grantPermissionInstructions(markets, owner, 1_900_000_000n, BigInt(PERMISSION_ACTIONS))),
    await initLedgerInstruction(markets, owner),
    await depositInstruction(markets, { owner, ownerUsdc, treasuryUsdc, amount: 600n * USDC, escrow: USDC }),
  ],
  deposit: async () => [await depositInstruction(markets, { owner, ownerUsdc, treasuryUsdc, amount: 10n * USDC, escrow: 0n })],
  relend: async () => relendInstructions(markets, { owner, amount: 10n * USDC }),
  withdraw: async () => [await withdrawInstruction(markets, { owner, ownerUsdc, treasuryUsdc, amount: 10n * USDC, escrow: 0n })],
  setUnit: async () => [await setUnitInstruction(markets, { owner, subaccount: 1, cap: 450n * USDC, pin: 0n })],
  setPolicy: async () => [await setPolicyInstruction(markets, owner, { ...DEFAULT_POLICY, earlyTrigger: true, lockHours: 48, crossAllowance: 100n * USDC, weeklyLimit: 400n * USDC, stormStartTs: 1_900_000_000n, stormEndTs: 1_900_007_200n })],
  renewPermission: async () => [await setPermissionInstruction(markets, owner, UNLIQ_PERMISSION_BITS, 1_900_000_000n, BigInt(PERMISSION_ACTIONS))],
  revokePermission: async () => [await setPermissionInstruction(markets, owner, 0n, 1_800_000_000n, null)],
};

const plan = (instructions: Instruction[], format: TransactionFormat, tables: AddressesByLookupTableAddress = {}) => planAction(createUnliqTransactionPlanner(owner, format, tables), instructions);

describe("every action is one atomic transaction", async () => {
  const tables: AddressesByLookupTableAddress = { [LOOKUP_TABLE]: await lookupTableAddresses(markets, treasuryUsdc) };
  const formats: { name: string; format: TransactionFormat; tables?: AddressesByLookupTableAddress }[] = [
    { name: "v1", format: 1 },
    { name: "v0 with the Unliq lookup table", format: 0, tables },
  ];

  for (const { name, format, tables: formatTables } of formats) {
    for (const [action, build] of Object.entries(actions)) {
      it(`${name}: ${action} fits one transaction within the size limit`, async () => {
        const message = await plan(await build(), format, formatTables);
        expect(getTransactionMessageSize(message)).toBeLessThanOrEqual(getTransactionMessageSizeLimit(message));
      });
    }
  }

  it("v0 messages resolve shared accounts through the lookup table", async () => {
    const message = await plan(await actions.attach!(), 0, tables);
    const compiled = compileTransactionMessage(message) as { addressTableLookups?: readonly { lookupTableAddress: string }[] };
    expect(compiled.addressTableLookups?.map((lookup) => lookup.lookupTableAddress)).toEqual([LOOKUP_TABLE]);
  });

  it("refuses an action that does not fit one v0 transaction without the table instead of splitting it", async () => {
    await expect(plan(await actions.attach!(), 0)).rejects.toThrow(/does not fit one transaction/);
    await expect(plan(await actions.relend!(), 0)).rejects.toThrow(/does not fit one transaction/);
  });
});

describe("instruction fields", () => {
  it("refuse a value outside their range instead of wrapping it", async () => {
    await expect(setPolicyInstruction(markets, owner, { ...DEFAULT_POLICY, lockHours: 256 })).rejects.toThrow(RangeError);
    await expect(setPolicyInstruction(markets, owner, { ...DEFAULT_POLICY, sweepWindowSecs: 2 ** 32 })).rejects.toThrow(RangeError);
    await expect(setPolicyInstruction(markets, owner, { ...DEFAULT_POLICY, stormEndTs: 1n << 63n })).rejects.toThrow(RangeError);
    expect(() => depositInstruction(markets, { owner, ownerUsdc, treasuryUsdc, amount: 1n << 64n, escrow: 0n })).toThrow(RangeError);
    expect(() => depositInstruction(markets, { owner, ownerUsdc, treasuryUsdc, amount: -1n, escrow: 0n })).toThrow(RangeError);
    await expect(setPolicyInstruction(markets, owner, { ...DEFAULT_POLICY, armScore: 65_536 })).rejects.toThrow(RangeError);
    await expect(setPolicyInstruction(markets, owner, { ...DEFAULT_POLICY, targetScore: 499.5 })).rejects.toThrow(RangeError);
  });
});
