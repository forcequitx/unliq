import { getAddressDecoder, type Address } from "@solana/kit";

const ascii = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0));

const LEDGER_DISCRIMINATOR = ascii("UNLIQLDG");
const UNIT_DISCRIMINATOR = ascii("UNLIQUNT");
const CONFIG_DISCRIMINATOR = ascii("UNLIQCFG");
export const LEDGER_SIZE = 616;
export const LOSS_WINDOW_DAYS = 7;
export const UNIT_SIZE = 304;
const CONFIG_SIZE = 136;
const EVENT_SIZE = 88;
/** What selects one account type among the program's accounts: its exact size and the 8-byte tag only the program can write. */
export type AccountKind = { size: number; discriminator: Uint8Array };
export const LEDGER_ACCOUNTS: AccountKind = { size: LEDGER_SIZE, discriminator: LEDGER_DISCRIMINATOR };
export const UNIT_ACCOUNTS: AccountKind = { size: UNIT_SIZE, discriminator: UNIT_DISCRIMINATOR };
/** Layout version the program writes into every account; other versions are refused. */
const ACCOUNT_VERSION = 1;

class Cursor {
  private readonly view: DataView;
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  address(offset: number): Address {
    return getAddressDecoder().decode(this.bytes.subarray(offset, offset + 32));
  }
  u8(offset: number) {
    return this.view.getUint8(offset);
  }
  u16(offset: number) {
    return this.view.getUint16(offset, true);
  }
  u32(offset: number) {
    return this.view.getUint32(offset, true);
  }
  u64(offset: number) {
    return this.view.getBigUint64(offset, true);
  }
  i64(offset: number) {
    return this.view.getBigInt64(offset, true);
  }
}

function checkAccount(bytes: Uint8Array, size: number, discriminator: Uint8Array, versionOffset: number, name: string) {
  if (bytes.length !== size || !discriminator.every((byte, index) => bytes[index] === byte) || bytes[versionOffset] !== ACCOUNT_VERSION) {
    throw new Error(`Not an Unliq ${name} account`);
  }
}

export type Ledger = {
  owner: Address;
  guard: Address;
  permission: Address;
  crossTrader: Address;
  usdcMint: Address;
  /** Jupiter Lend's jlUSDC share mint. */
  fTokenMint: Address;
  canonicalMint: Address;
  lending: Address;
  guardUsdc: Address;
  guardJl: Address;
  guardCanonical: Address;
  principal: bigint;
  escrow: bigint;
  onVenue: bigint;
  drawnTotal: bigint;
  unusedPinsTotal: bigint;
  armedNeedTotal: bigint;
  feesOwed: bigint;
  rescues: bigint;
  savedTotal: bigint;
  /** Most of the owner's own idle cross USDC rescues may use; zero is off. */
  crossAllowance: bigint;
  /** Allowance money currently inside positions. */
  crossInUse: bigint;
  /** Most money Unliq may have in positions plus lose over 7 days; zero is off. */
  weeklyLimit: bigint;
  /** Owner-marked Storm Mode event window in unix seconds; both zero is none. */
  stormStartTs: bigint;
  stormEndTs: bigint;
  /** UTC day of the newest `lossByDay` bucket. */
  lossLastDay: bigint;
  /** Money that did not come back from closed positions, per UTC day, indexed by day modulo 7. */
  lossByDay: bigint[];
  armScore: number;
  triggerScore: number;
  targetScore: number;
  lendShareBps: number;
  sweepWindowSecs: number;
  /** Rescues start at the lower of `triggerScore` and 25 below Phoenix's cancel tier, never closer than 100 to the target. */
  earlyTrigger: boolean;
  /** Hours of maximum funding a closed-period lock prepares for. */
  lockHours: number;
  /** Units created and not yet closed; the ledger closes only at zero. */
  unitCount: number;
};

export function decodeLedger(bytes: Uint8Array): Ledger {
  checkAccount(bytes, LEDGER_SIZE, LEDGER_DISCRIMINATOR, 551, "ledger");
  const cursor = new Cursor(bytes);
  return {
    owner: cursor.address(8),
    guard: cursor.address(40),
    permission: cursor.address(72),
    crossTrader: cursor.address(104),
    usdcMint: cursor.address(136),
    fTokenMint: cursor.address(168),
    canonicalMint: cursor.address(200),
    lending: cursor.address(232),
    guardUsdc: cursor.address(264),
    guardJl: cursor.address(296),
    guardCanonical: cursor.address(328),
    principal: cursor.u64(360),
    escrow: cursor.u64(368),
    onVenue: cursor.u64(376),
    drawnTotal: cursor.u64(384),
    unusedPinsTotal: cursor.u64(392),
    armedNeedTotal: cursor.u64(400),
    feesOwed: cursor.u64(408),
    rescues: cursor.u64(416),
    savedTotal: cursor.u64(424),
    crossAllowance: cursor.u64(432),
    crossInUse: cursor.u64(440),
    weeklyLimit: cursor.u64(448),
    stormStartTs: cursor.i64(456),
    stormEndTs: cursor.i64(464),
    lossLastDay: cursor.i64(472),
    lossByDay: Array.from({ length: LOSS_WINDOW_DAYS }, (_, index) => cursor.u64(480 + index * 8)),
    sweepWindowSecs: cursor.u32(536),
    armScore: cursor.u16(540),
    triggerScore: cursor.u16(542),
    targetScore: cursor.u16(544),
    lendShareBps: cursor.u16(546),
    earlyTrigger: cursor.u8(549) === 1,
    lockHours: cursor.u8(550),
    unitCount: cursor.u32(552),
  };
}

export type Unit = {
  owner: Address;
  ledger: Address;
  trader: Address;
  pythFeed: Address;
  /** Phoenix asset id the Pyth feed prices for the sweep veto. */
  pythAssetId: number;
  /** USDC account of the keeper whose sample started the current safe window (the zero address when none is open); the window sweep pays its tip there. */
  windowKeeperUsdc: Address;
  cap: bigint;
  pin: bigint;
  drawn: bigint;
  armedNeed: bigint;
  /** Part of `drawn` that came from the owner's cross allowance. */
  allowanceInUse: bigint;
  lastRescueTs: bigint;
  windowStartTs: bigint;
  lastSampleTs: bigint;
  subaccount: number;
  /** The owner's own value in the subaccount, which a settle does not count as Unliq's; signed, and 0 while nothing is drawn. */
  collateralBefore: bigint;
};

export function decodeUnit(bytes: Uint8Array): Unit {
  checkAccount(bytes, UNIT_SIZE, UNIT_DISCRIMINATOR, 237, "unit");
  const cursor = new Cursor(bytes);
  return {
    owner: cursor.address(8),
    ledger: cursor.address(40),
    trader: cursor.address(72),
    pythFeed: cursor.address(104),
    windowKeeperUsdc: cursor.address(136),
    cap: cursor.u64(168),
    pin: cursor.u64(176),
    drawn: cursor.u64(184),
    armedNeed: cursor.u64(192),
    allowanceInUse: cursor.u64(200),
    lastRescueTs: cursor.i64(208),
    windowStartTs: cursor.i64(216),
    lastSampleTs: cursor.i64(224),
    pythAssetId: cursor.u32(232),
    subaccount: cursor.u8(236),
    collateralBefore: cursor.i64(240),
  };
}

/** `openLedgers` counts ledgers created and not yet closed; the config closes only at zero. */
export type Config = { treasuryUsdc: Address; usdcMint: Address; openLedgers: bigint };

export function decodeConfig(bytes: Uint8Array): Config {
  checkAccount(bytes, CONFIG_SIZE, CONFIG_DISCRIMINATOR, 72, "config");
  const cursor = new Cursor(bytes);
  return { treasuryUsdc: cursor.address(8), usdcMint: cursor.address(40), openLedgers: cursor.u64(80) };
}

const EVENT_KIND = {
  1: "deposit",
  2: "withdraw",
  3: "arm",
  4: "rescue",
  5: "observe",
  6: "sweep",
  7: "lock",
  8: "unit",
  9: "loss",
  10: "relend",
} as const;

export type UnliqEvent = {
  kind: (typeof EVENT_KIND)[keyof typeof EVENT_KIND];
  owner: Address;
  amount: bigint;
  /** Second and third amounts, whose meaning depends on `kind` (see the `EVENT_*` constants in the program's `events.rs`). */
  secondary: bigint;
  tertiary: bigint;
  tip: bigint;
  scoreBefore: bigint;
  scoreAfter: bigint;
  subaccount: number;
};

export function decodeEvent(bytes: Uint8Array): UnliqEvent | null {
  if (bytes.length !== EVENT_SIZE) return null;
  const cursor = new Cursor(bytes);
  const kind = EVENT_KIND[cursor.u8(81) as keyof typeof EVENT_KIND];
  if (!kind) return null;
  return {
    kind,
    owner: cursor.address(0),
    amount: cursor.u64(32),
    secondary: cursor.u64(40),
    tertiary: cursor.u64(48),
    tip: cursor.u64(56),
    scoreBefore: cursor.u64(64),
    scoreAfter: cursor.u64(72),
    subaccount: cursor.u8(80),
  };
}

const EVENT_TAG = btoa("unliq");

/** Unliq events in a transaction's log messages ("Program data: <tag> <event>"), kept only from lines `programId` itself logged:
the runtime's "invoke" and "success"/"failed" lines show which program is running, so another program cannot forge an event. */
export function eventsFromLogs(logs: readonly string[], programId: Address): UnliqEvent[] {
  const events: UnliqEvent[] = [];
  const running: string[] = [];
  for (const line of logs) {
    const call = line.match(/^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) (invoke \[\d+\]$|success$|failed)/);
    if (call) {
      if (call[2]!.startsWith("invoke")) running.push(call[1]!);
      else running.pop();
      continue;
    }
    const parts = line.startsWith("Program data: ") ? line.slice("Program data: ".length).split(" ") : [];
    if (running.at(-1) !== programId || parts.length !== 2 || parts[0] !== EVENT_TAG || !parts[1]) continue;
    const event = decodeEvent(Uint8Array.from(atob(parts[1]), (character) => character.charCodeAt(0)));
    if (event) events.push(event);
  }
  return events;
}
