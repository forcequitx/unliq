import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { AccountRole, getAddressDecoder, type Address, type Instruction } from "@solana/kit";
import { describe, expect, it } from "vitest";

import {
  UNLIQ_ERRORS,
  USDC,
  armInstruction,
  closeConfigInstruction,
  closeLedgerInstruction,
  closeUnitInstruction,
  decodeEvent,
  decodeLedger,
  decodeUnit,
  depositInstruction,
  grantPermissionInstructions,
  initConfigInstruction,
  initLedgerInstruction,
  lockClosedPeriodInstruction,
  lookupTableAddresses,
  observeInstruction,
  relendInstruction,
  relendInstructions,
  rescueInstruction,
  setPermissionInstruction,
  setPolicyInstruction,
  setUnitInstruction,
  sweepInstruction,
  withdrawInstruction,
  type UnliqMarkets,
} from "../src";

type Vector = { name: string; programId: string; data: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[] };
const fixturePath = fileURLToPath(new URL("../../../tests/fixtures/instruction-vectors.json", import.meta.url));
const fixture: { vectors: Vector[]; lookupTable: string[]; layouts: Record<string, string> } = JSON.parse(readFileSync(fixturePath, "utf8"));

const fixed = (seed: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(seed));
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

const markets: UnliqMarkets = {
  programId: fixed(1),
  jupiter: {
    usdcMint: fixed(2),
    lendingAdmin: fixed(3),
    lending: fixed(4),
    fTokenMint: fixed(5),
    supplyTokenReserves: fixed(6),
    supplyPosition: fixed(7),
    rateModel: fixed(8),
    vault: fixed(9),
    claimAccount: fixed(10),
    liquidity: fixed(11),
    rewardsRateModel: fixed(12),
  },
  phoenix: {
    canonicalMint: fixed(13),
    globalVault: fixed(14),
    perpAssetMap: fixed(15),
    withdrawQueue: fixed(19),
    globalTraderIndex: [fixed(16), fixed(17)],
    activeTraderBuffer: [fixed(18)],
  },
};
const owner = fixed(20);
const ownerUsdc = fixed(21);
const treasury = fixed(22);
const target = { keeper: fixed(23), keeperUsdc: fixed(24), owner, subaccount: 1 };

const built: Record<string, Promise<Instruction>> = {
  initConfig: initConfigInstruction(markets, owner, treasury),
  initLedger: initLedgerInstruction(markets, owner),
  deposit: depositInstruction(markets, { owner, ownerUsdc, treasuryUsdc: treasury, amount: 600n * USDC, escrow: USDC }),
  relend: relendInstruction(markets, { owner, amount: 10n * USDC }),
  createPhoenixTokenAccount: relendInstructions(markets, { owner, amount: 10n * USDC }).then((instructions) => instructions[0]!),
  withdraw: withdrawInstruction(markets, { owner, ownerUsdc, treasuryUsdc: treasury, amount: 90n * USDC, escrow: 5n * USDC }),
  setUnit: setUnitInstruction(markets, { owner, subaccount: 1, cap: 450n * USDC, pin: 100n * USDC, pyth: { feed: fixed(25), assetId: 7 } }),
  setPolicy: setPolicyInstruction(markets, owner, {
    armScore: 600,
    triggerScore: 800,
    targetScore: 500,
    lendShareBps: 8_000,
    sweepWindowSecs: 3_600,
    earlyTrigger: true,
    lockHours: 48,
    crossAllowance: 250n * USDC,
    weeklyLimit: 400n * USDC,
    stormStartTs: 1_900_000_000n,
    stormEndTs: 1_900_007_200n,
  }),
  closeUnit: closeUnitInstruction(markets, owner, 1),
  closeUnitByAuthority: closeUnitInstruction(markets, owner, 1, target.keeper),
  closeLedger: closeLedgerInstruction(markets, { authority: target.keeper, owner, ownerUsdc, treasuryUsdc: treasury }),
  closeConfig: closeConfigInstruction(markets, owner, true),
  arm: armInstruction(markets, target),
  rescue: rescueInstruction(markets, target),
  observe: observeInstruction(markets, target, [0, 7]),
  sweep: sweepInstruction(markets, target, { treasuryUsdc: treasury, pythFeed: fixed(25), windowKeeperUsdc: fixed(26), targetLeverageBps: 140_000n }),
  lockClosedPeriod: lockClosedPeriodInstruction(markets, target, [0]),
  createPermission: grantPermissionInstructions(markets, owner, 1_900_000_000n, 500n).then((instructions) => instructions[0]!),
  grantPermission: grantPermissionInstructions(markets, owner, 1_900_000_000n, 500n).then((instructions) => instructions[1]!),
  revokePermission: setPermissionInstruction(markets, owner, 0n, 1_800_000_000n, null),
};

const isSigner = (role: AccountRole) => role === AccountRole.READONLY_SIGNER || role === AccountRole.WRITABLE_SIGNER;
const isWritable = (role: AccountRole) => role === AccountRole.WRITABLE || role === AccountRole.WRITABLE_SIGNER;

describe("instruction parity with the tested Rust client", () => {
  it("covers every vector", () => {
    expect(Object.keys(built).sort()).toEqual(fixture.vectors.map((vector) => vector.name).sort());
  });

  for (const vector of fixture.vectors) {
    it(vector.name, async () => {
      const instruction = await built[vector.name]!;
      expect(instruction.programAddress).toBe(vector.programId);
      expect(hex(new Uint8Array(instruction.data ?? []))).toBe(vector.data);
      const accounts = (instruction.accounts ?? []).map((meta) => ({
        pubkey: meta.address,
        isSigner: isSigner(meta.role),
        isWritable: isWritable(meta.role),
      }));
      expect(accounts).toEqual(vector.accounts);
    });
  }
});

describe("lookup table parity with the tested Rust client", () => {
  it("lists the same shared accounts in the same order", async () => {
    expect(await lookupTableAddresses(markets, treasury)).toEqual(fixture.lookupTable);
  });
});

describe("account layout parity with the program", () => {
  it("decodes a ledger", () => {
    const ledger = decodeLedger(fromHex(fixture.layouts.ledger!));
    expect(ledger.owner).toBe(fixed(20));
    expect(ledger.guardCanonical).toBe(fixed(26));
    expect(ledger.fTokenMint).toBe(fixed(5));
    expect([ledger.principal, ledger.escrow, ledger.onVenue, ledger.drawnTotal]).toEqual([1n, 2n, 3n, 4n]);
    expect([ledger.unusedPinsTotal, ledger.armedNeedTotal, ledger.feesOwed, ledger.rescues, ledger.savedTotal]).toEqual([6n, 7n, 8n, 9n, 10n]);
    expect([ledger.armScore, ledger.triggerScore, ledger.targetScore, ledger.lendShareBps, ledger.sweepWindowSecs]).toEqual([600, 800, 500, 8000, 3600]);
    expect([ledger.crossAllowance, ledger.crossInUse, ledger.earlyTrigger, ledger.lockHours, ledger.unitCount]).toEqual([11n, 12n, true, 48, 3]);
    expect([ledger.weeklyLimit, ledger.stormStartTs, ledger.stormEndTs, ledger.lossLastDay]).toEqual([13n, 14n, 15n, 16n]);
    expect(ledger.lossByDay).toEqual([17n, 18n, 19n, 20n, 21n, 22n, 23n]);
  });

  it("decodes a unit", () => {
    const unit = decodeUnit(fromHex(fixture.layouts.unit!));
    expect([unit.cap, unit.pin, unit.drawn, unit.armedNeed, unit.allowanceInUse]).toEqual([450n, 100n, 155n, 12n, 30n]);
    expect([unit.lastRescueTs, unit.windowStartTs, unit.lastSampleTs]).toEqual([1000n, 2000n, 3000n]);
    expect(unit.subaccount).toBe(1);
    expect(unit.windowKeeperUsdc).toBe(fixed(30));
    expect(unit.pythFeed).toBe(fixed(29));
    expect(unit.pythAssetId).toBe(7);
    expect(unit.collateralBefore).toBe(640n);
  });

  it("decodes an event", () => {
    const event = decodeEvent(fromHex(fixture.layouts.event!));
    expect(event).toEqual({ kind: "rescue", owner: fixed(20), amount: 155n, secondary: 1n, tertiary: 2n, tip: 3n, scoreBefore: 824n, scoreAfter: 499n, subaccount: 1 });
  });

  it("lists error codes in the program's order", () => {
    const source = readFileSync(fileURLToPath(new URL("../../../programs/unliq/src/error.rs", import.meta.url)), "utf8");
    const body = source.slice(source.indexOf("pub enum UnliqError"), source.indexOf("impl From"));
    const variants = [...body.matchAll(/^\s+([A-Z][A-Za-z]+)(?: = \d+)?,$/gm)].map((match) => match[1]);
    expect(variants).toEqual([...UNLIQ_ERRORS]);
  });
});
