# Unliq program

The on-chain contract: a Pinocchio 0.9.3 Solana program, and the only code that runs on chain. The keeper, deployer commands, app, alert bot and TypeScript client call it or read its accounts and events. Concepts are in the [root README](../../README.md); [`VERIFY.md`](../../VERIFY.md) checks its claims.

## Reading order

1. [`src/lib.rs`](src/lib.rs): the entrypoint. The first byte of instruction data is a tag ([`src/instructions/tag.rs`](src/instructions/tag.rs)) that selects one handler.
2. [`src/state.rs`](src/state.rs): the three accounts the program owns (`Config`, `Ledger`, `Unit`) and every field they store.
3. [`src/constants.rs`](src/constants.rs) and [`src/error.rs`](src/error.rs): every limit, score, fee and tip, and every error code ([Errors](#errors)).
4. The handlers in [`src/instructions/`](src/instructions/), one file per instruction (table below).
5. The shared code they call (second table).

## Accounts

| Account | Seeds | Holds |
|---|---|---|
| Config | `["config"]` | Treasury USDC account and USDC mint (taken from the treasury account), set once by the upgrade authority. The count of open ledgers, which must be zero for `close_config` unless the upgrade authority forces the close. |
| Ledger | `["ledger", owner]` | Reserve totals (principal, escrow, on-venue, drawn, unused pins, armed need, owed fees, rescues and money saved). The cross allowance and how much of it is in positions. The weekly loss limit with 7 daily loss buckets and the newest bucket's day. The Storm Mode window, policy and count of open units. The addresses it checks: owner, guard (with its bump), Phoenix permission, cross trader, the guard's token accounts and their mints, and the Jupiter lending account. |
| Guard | `["guard", owner]` | No data. Signs CPIs; owns the guard USDC, jlUSDC and Phoenix-token accounts; holds the owner's Phoenix permission. |
| Unit | `["unit", owner, subaccount]` (subaccount is one `u8` byte) | The owner, ledger and Phoenix trader account it protects. Cap, pin, drawn (and how much of it is cross allowance money), armed need and the time of the last rescue or lock that reached its amount (for pacing). The safe-window state, including the keeper whose sample opened the window. The optional Pyth veto feed and the asset it prices. `collateral_before`: the subaccount's effective collateral before Unliq's first draw, which a settle never counts as Unliq's. |

Config is 136 bytes, Ledger 616 and Unit 304 (compile-time asserts in `state.rs`). Each starts with an 8-byte ASCII discriminator (`UNLIQCFG`, `UNLIQLDG`, `UNLIQUNT`), stores layout version 1 in a `version` byte at offset 72, 551 and 237, and ends with 48, 56 and 56 reserved zero bytes. A load refuses any other discriminator, size or version (`InvalidAccountData`). Unit's `collateral_before` is a signed i64 at offset 240 and can be negative. [`packages/client/src/layouts.ts`](../../packages/client/src/layouts.ts) decodes every field except the ledger's `guard_bump` at the same offsets. `create_program_account` ([`src/pda_account.rs`](src/pda_account.rs)) also adopts an address someone pre-funded, so a stranger cannot block creation.

## Instructions

Instruction data starts with the one-byte tag. Integers are little-endian, and trailing bytes are refused. The keeper instructions and `relend` continue with two bytes: the counts of Phoenix global-trader-index and active-trader-buffer accounts at the end of the account list. Each list holds 1 to 16 accounts (`MAX_ARENA_ACCOUNTS`), all owned by Phoenix.

| Tag | File | Signer | Data after the tag | What it does |
|---|---|---|---|---|
| 0 | `init_config.rs` | upgrade authority | none | Creates the config: treasury USDC account and USDC mint. |
| 1 | `init_ledger.rs` | owner | none | Creates the owner's ledger (their reserve) and the guard's USDC, jlUSDC and Phoenix-token accounts. |
| 2 | `deposit.rs` | owner | amount u64, escrow u64 (not both 0) | Adds USDC to the reserve (split between the instant tier and Jupiter Lend) and to the keeper tip escrow. |
| 3 | `withdraw.rs` | owner | amount u64, escrow u64 (not both 0) | Takes USDC out of the reserve and the escrow, charging the yield fee on gains. |
| 4 | `set_unit.rs` | owner | subaccount u8, cap u64, pin u64, Pyth feed address (32 bytes, all zeros for none), Pyth asset id u32 | Protects one Phoenix subaccount: its cap, its pin and an optional Pyth veto feed. Creates the unit on the first call and updates it after. |
| 5 | `set_policy.rs` | owner | arm u16, trigger u16, target u16, lend share bps u16, sweep window secs u32, early trigger u8, lock hours u8, cross allowance u64, weekly limit u64, storm start i64, storm end i64 | Sets the owner's scores, lend share, safe window, early trigger, lock horizon, cross allowance, weekly loss limit and Storm Mode window. |
| 6 | `close_unit.rs` | owner while nothing is drawn (`UnitHasOutstanding` otherwise), or the upgrade authority at any time | none | Stops protecting a subaccount and returns the unit's rent to the owner. |
| 7 | `arm.rs` | any keeper | arena counts | Moves money from Jupiter Lend to the instant tier, so a rescue does not wait on Lend. Runs when a unit's score reaches the arm level, or while Storm Mode is on (from 30 minutes before the owner's event until it ends). An armed unit stays armed until its score is more than 50 below the arm level (`ARM_RELEASE_BAND`), so a score hovering at the arm level moves the money once. When the unit needs nothing armed (score below that band with Storm Mode over, position closed, or no cap or weekly room left), it lends the instant money above the larger of the armed total and the owner's instant share back to Jupiter Lend, unless Jupiter Lend is paused. Only an arm that moves money for a unit with nothing armed tips the keeper; a top-up and a lend-back pay no tip. |
| 8 | `rescue.rs` | any keeper | arena counts | Once a subaccount's score reaches the effective trigger (the owner's trigger, or the early trigger below Phoenix's cancel tier), deposits enough to bring it down to the owner's target. Stays within the cap, other units' pins and the weekly limit. Takes cross-account money first, then the instant tier, then Jupiter Lend. Re-reads the margin and reverts with `PostCheckFailed` if the score is more than 5 points above the projection. |
| 9 | `observe.rs` | any keeper | arena counts, asset count u8, asset ids u32 (at most 8, distinct, one per held position) | Takes a free margin sample. It passes at a score of 400 or less with no held market closed or reopening, and keeps or resets the unit's safe window. It moves no money, so it leaves the armed need for `arm` to clear. |
| 10 | `sweep.rs` | any keeper | arena counts, target leverage bps u64 | Returns drawn money (from rescues and locks) to the cross account after a full safe window, tipping the keeper whose sample opened it (or the sweeping keeper when that keeper's USDC account cannot receive the tip). Once the subaccount holds no position, it settles at once instead: it moves the whole collateral to cross, only collateral above `collateral_before` counts as Unliq's, and the rest is booked as a loss. Hawkeye counts a resting order as a position, so a subaccount left with only resting orders neither settles nor passes a sample (`AssetNotHeld`, `AssetsIncomplete`): unless a window completed earlier is still under 20 minutes old, its drawn money returns only once the owner cancels the orders or they fill. A cross-account unit (subaccount 0) settles only once the cross account holds no position. |
| 11 | `lock_closed_period.rs` | any keeper | arena counts, asset count u8, asset ids u32 (at most 8, distinct, one per held position) | While every market the subaccount holds is in a closed period (weekend, holiday, commodity break), deposits enough to survive its reopening price band plus the owner's `lock_hours` of funding. Locks share the rescue pacing gap: below score 900, a lock waits 10 minutes after the unit's last rescue or lock that reached its amount. A held market with no mark price refuses the lock (`MissingIndexPrice`). |
| 12 | `relend.rs` | owner | arena counts, amount u64 (not 0) | Moves USDC from the owner's Phoenix cross account back into the reserve, measuring what arrives. The whole amount that left the cross account, any Phoenix fee included, leaves `on_venue`; only what arrived beyond Unliq's money there is new principal. |
| 13 | `close_ledger.rs` | owner, or the upgrade authority; either only once every unit is closed (`LedgerHasUnits` otherwise) | none | Converts the reserve to USDC and pays owed fees and the yield fee (waived when the treasury cannot receive them). Sends the rest and the rent to the owner and closes the ledger. If there is money to send and the owner has no USDC associated token account, it creates one, paid by the signer and repaid from the ledger's rent. A ledger left by a force-closed config still closes under a new one. |
| 14 | `close_config.rs` | upgrade authority | force u8: 0, or 1 to close while ledgers are open | Closes the config once no ledger is open (or forced), returning its rent. |

<details>
<summary><b>Account lists, in order (W = writable, S = signer)</b></summary>

- **init_config:** authority (W, S), config (W), program data, treasury USDC account, system program.
- **init_ledger:** owner (W, S), config (W), ledger (W), guard, guard USDC (W), guard jlUSDC (W), guard Phoenix token (W), USDC mint, jlUSDC mint, Phoenix collateral mint, Ember state, Phoenix global config, Jupiter lending, system, token and associated-token programs.
- **deposit / withdraw:** owner (S), ledger (W), owner USDC (W), config, treasury USDC (W), guard (W), guard USDC (W), USDC mint, token program, then the Jupiter block.
- **set_unit:** owner (W, S), ledger (W), unit (W), guard USDC, guard jlUSDC, Jupiter lending, system program.
- **set_policy:** owner (S), ledger (W).
- **close_unit:** authority (W, S), owner (W), ledger (W), unit (W), program data.
- **close_ledger:** authority (W, S), owner (W), owner USDC (W), config (W), treasury USDC (W), program data, ledger (W), guard (W), guard USDC (W), guard Phoenix token (W), USDC mint, Phoenix collateral mint (W), token program, Ember program, Ember state, Ember vault (W), then the Jupiter block.
- **close_config:** authority (W, S), config (W), program data.
- **relend:** owner (S), ledger (W), owner USDC (W), owner Phoenix token (W), guard (W), guard USDC (W), USDC mint, Phoenix collateral mint (W), token program, cross trader (W), cross unit (W), Phoenix, Phoenix log authority, Phoenix global config (W), PerpAssetMap (W), Phoenix global vault (W), Phoenix withdraw queue (W), Ember program, Ember state, Ember vault (W), then the Jupiter block, then the arenas (W).
- **Keeper prefix** (every keeper instruction except `observe`): keeper (W, S), keeper USDC (W, never the guard's USDC account), ledger (W), unit (W), guard (W), guard USDC (W), guard Phoenix token (W), subaccount trader (W), cross trader (W), Phoenix permission (W), Phoenix global vault (W), USDC mint, Phoenix collateral mint (W), token program, Ember program, Ember state, Ember vault (W), Hawkeye, Phoenix, Phoenix log authority, Phoenix global config (W), PerpAssetMap (W), then the Jupiter block, then extras (rescue and lock: cross unit (W); sweep: config, treasury USDC (W), Pyth price, the unit's window keeper USDC (W), cross unit (W)), then the arenas (W).
- **Cross unit:** the owner's subaccount-0 unit address (`["unit", owner, 0]`), passed whether or not that unit exists and checked against its derived address. While it has money drawn and is not the instruction's own unit, `rescue`, `lock_closed_period`, `sweep` and `relend` move its `collateral_before` by exactly the money they move out of or into the cross account. That money never counts as the cross unit's gain or loss.
- **observe:** keeper (W, S), keeper USDC (a token account of the ledger's USDC mint, never the guard's), ledger (W; the program only reads it), unit (W), subaccount trader, Hawkeye, Phoenix, Phoenix log authority, Phoenix global config, PerpAssetMap, then the arenas.
- **Jupiter block (15):** Jupiter Lend program, guard jlUSDC (W), lending admin, lending (W), jlUSDC mint (W), supply token reserves (W), supply position (W), rate model, vault (W), claim account (W), liquidity (W), liquidity program, rewards rate model, associated-token program, system program.

The order and W flags match the client builders ([`packages/client/src/instructions.ts`](../../packages/client/src/instructions.ts) and the Rust test client [`tests/src/client.rs`](../../tests/src/client.rs)). The program enforces writability where it writes; Phoenix, Ember and Jupiter enforce the rest.

</details>

## Events

Each event is one 88-byte record logged with `sol_log_data` as two fields: the ASCII tag `unliq`, then the record ([`src/events.rs`](src/events.rs)). Integers are little-endian u64 unless noted. Fields an event kind does not use are zero. A score of `u64::MAX` means the account has no positive collateral.

| Offset | Field | Holds |
|---|---|---|
| 0 | `owner` | The ledger owner's address (32 bytes). |
| 32 | `amount` | The main amount in USDC atoms (for `observe`, the safe window's start time). |
| 40 | `secondary` | A second amount; its meaning depends on `kind` (below). |
| 48 | `tertiary` | A third amount; its meaning depends on `kind` (below). |
| 56 | `tip` | The keeper tip paid, in USDC atoms. |
| 64 | `score_before` | The score before the instruction: set by arm, rescue, observe, lock and sweep (a window sweep or a settle); zero for the owner's instructions and the loss record. |
| 72 | `score_after` | The score after the instruction: set by rescue, lock and a window sweep; zero for the others. |
| 80 | `subaccount` | The Phoenix subaccount (`u8`). |
| 81 | `kind` | The event kind (`u8`, below); bytes 82 to 87 are zero padding. |

| Kind | Name | `amount` | `secondary` | `tertiary` |
|---|---|---|---|---|
| 1 | deposit | Into the reserve | Into the tip escrow | Lent to Jupiter |
| 2 | withdraw | From the reserve | From the tip escrow | Yield fee (at ledger close too; owed fees paid there were reported by the events that charged them) |
| 3 | arm | Moved from Jupiter Lend to the instant tier | The unit's armed need | Lent back to Jupiter Lend once the need fell |
| 4 | rescue | Rescued | Of it, from the cross account | Of it, from Jupiter Lend |
| 5 | observe | The safe window's start time (0 when none is open) | — | — |
| 6 | sweep | Moved back | Drawn money settled | Save fee |
| 7 | lock | Locked | Required | Of it, from Jupiter Lend |
| 8 | unit | The unit's cap | Its pin | — |
| 9 | loss | Did not come back; counts against the weekly limit | Drawn money settled | — |
| 10 | relend | Returned from the cross account to the reserve | — | Lent to Jupiter |

[`packages/client/src/layouts.ts`](../../packages/client/src/layouts.ts) (`decodeEvent`) and [`history.ts`](../../packages/client/src/history.ts) read these records back from the ledger's transactions, keeping only those Unliq logged about the ledger's owner.

## Errors

Unliq's own checks fail with `Custom(code)`; codes are fixed and new ones are appended ([`src/error.rs`](src/error.rs)). An account list that is too short returns the built-in `NotEnoughAccountKeys`, and a token-account slot holding an account of another size or owner returns the built-in `InvalidAccountData`. An error raised inside Phoenix, Ember or Jupiter keeps that program's own code.

<details>
<summary>All 42 codes</summary>

| Code | Name | Meaning |
|---|---|---|
| 6000 | `InvalidInstruction` | Unknown tag, short or trailing data, a flag other than 0 or 1, too many or repeated asset ids, trailing accounts, arena counts out of bounds, or a zero amount. |
| 6001 | `InvalidProgramId` | A program account is not the expected program. |
| 6002 | `InvalidAccountAddress` | An account is not at the address the ledger, unit or a pinned constant requires. |
| 6003 | `InvalidAccountOwner` | An account is not owned by the expected program, or a token account by the expected wallet. |
| 6004 | `InvalidAccountData` | An account's size, discriminator, layout version or contents are not what Unliq can read. |
| 6005 | `MissingSigner` | A required signer did not sign. |
| 6006 | `NotWritable` | An account the instruction changes was not passed as writable. |
| 6007 | `AlreadyInitialized` | The account to create already exists. |
| 6008 | `NotUpgradeAuthority` | The signer is not the program's upgrade authority. |
| 6009 | `MintMismatch` | A token account or mint is for a different token than expected. |
| 6010 | `InvalidPolicy` | A policy setting is outside its allowed bounds. |
| 6011 | `MathOverflow` | An amount overflowed. |
| 6012 | `PinsExceedReserve` | Unused pins would exceed the reserve. |
| 6013 | `InsufficientReserve` | The reserve, or the funding it can reach now, holds less than the amount asked for. |
| 6014 | `BelowTrigger` | The score is below the effective rescue trigger. |
| 6015 | `RescuePaced` | A rescue or lock of the unit reached its full amount within the pacing gap, and the score is below the bypass score. |
| 6016 | `NothingToDraw` | Cap, pins, weekly limit and funding leave nothing to move into the subaccount. |
| 6017 | `RescueNotUseful` | Even the most money available would leave the score at or above the useful limit. |
| 6018 | `PostCheckFailed` | A rescue left the score above its projection. |
| 6019 | `SweepWindowIncomplete` | No safe window spans the owner's sweep window yet: none is open, it is too short, or its last sample is too old. |
| 6020 | `SweepMovedTooMuch` | Phoenix moved more than the unit's drawn money, beyond the rounding tolerance. |
| 6021 | `SweepDeferredByPyth` | A fresh Pyth price disagrees with Phoenix's mark in the position's favour, so the sweep waits. |
| 6022 | `NothingOutstanding` | The unit has nothing drawn to sweep. |
| 6023 | `LockNotClosedPeriod` | A held market is not in a closed period. |
| 6024 | `NothingToLock` | The subaccount holds no position, or already survives the closed period without a deposit. |
| 6025 | `AssetsIncomplete` | The asset ids given do not match the subaccount's position count. |
| 6026 | `AssetNotHeld` | An asset id is not held by the subaccount, or not in Phoenix's PerpAssetMap (including a sweep's Pyth veto asset). |
| 6027 | `MissingIndexPrice` | Phoenix has no last known index price, or no mark price, for a held market. |
| 6028 | `UnitHasOutstanding` | The owner cannot close a unit that still has money drawn. |
| 6029 | `InsufficientEscrow` | The escrow holds less than the escrow amount asked for. |
| 6030 | `HawkeyeReturnMissing` | Hawkeye returned no data, data from another program, or data of the wrong size. |
| 6031 | `WithdrawalQueued` | Phoenix only queued a withdrawal; nothing arrived. |
| 6032 | `SweepNotFull` | A partial sweep left money drawn while Phoenix still allowed more to move. |
| 6033 | `CrossUnitSettlesWhenClosed` | A cross-account unit settles only once the cross account holds no position. |
| 6034 | `MathUnderflow` | An amount went below zero. |
| 6035 | `UnitLedgerMismatch` | The unit belongs to another ledger or owner. |
| 6036 | `HawkeyeAssetMismatch` | Hawkeye answered for a different asset than the one asked about. |
| 6037 | `UnwrapReturnedNothing` | Ember's unwrap delivered no USDC. |
| 6038 | `SweepMovedNothing` | Phoenix moved nothing for the sweep's target leverage. |
| 6039 | `SweepLeftScoreHigh` | The sweep would leave the score above its limit. |
| 6040 | `LedgerHasUnits` | A ledger closes only once every unit of it is closed. |
| 6041 | `LedgersRemain` | The config closes only once every ledger is closed, unless the upgrade authority forces it. |

The TypeScript client lists the same names in code order (`UNLIQ_ERRORS` in [`packages/client/src/constants.ts`](../../packages/client/src/constants.ts)), which the parity test checks.

</details>

## Shared code

| File | Holds |
|---|---|
| `src/instructions/shared/accounting.rs` | Reserve bookkeeping used by more than one handler: reading the reserve, drawn and pin totals, returns, fees, tips, and finding the drawn cross unit (`drawn_cross_unit`). |
| `src/instructions/shared/guard.rs` | The guard PDA's seeds and the signer used for every guard-signed CPI. |
| `src/instructions/shared/owner_reserve_accounts.rs` | The account list shared by `deposit` and `withdraw`, with its owner, mint and treasury checks. |
| `src/instructions/shared/keeper_context.rs` | The account lists of the keeper instructions (`arm`, `rescue`, `sweep`, `lock_closed_period`, and the shorter one of `observe`) with every address and owner check. Also the funding order of rescues and locks. |
| `src/math.rs` | Pure arithmetic: scores, rescue sizing, fees, locks, the weekly loss window, Storm Mode timing, the Pyth veto. Unit-tested at the bottom of the file. |
| `src/cpi.rs` | Calls into Phoenix, Hawkeye, Ember, Jupiter Lend and the token program. |
| `src/external.rs` | Reads other programs' accounts (Phoenix, Ember state, Jupiter Lend, Pyth, token accounts, the loader's `ProgramData` for the upgrade authority) and checks their addresses and owners. |
| `src/parse.rs` | Reads instruction data and walks the account list. |
| `src/pda_account.rs` | Creates and closes the program's own accounts. |
| `src/events.rs` | The 88-byte event record ([Events](#events)). `deposit`, `withdraw`, `set_unit`, `arm` (when the need changed or money moved), `rescue`, `observe`, `sweep`, `lock_closed_period`, `relend` and `close_ledger` log it. The client reads it back for history, CSV export and the weekly report. |

## Score

Every threshold is a Phoenix risk score, defined in the root README's [Glossary](../../README.md#-glossary). Defaults: arm at 600, rescue at 800, rescue down to 500.

## Build and test

`npm run build:program` builds it and `npm run test:program` runs every test (after `npm run fetch:fixture` once), both in Docker on any operating system ([root README](../../README.md#-quick-start)). The integration tests live in [`tests/`](../../tests/), one file per instruction or flow. `vectors.rs` writes the bytes the TypeScript parity test compares. `npm run test:program -- -p unliq --lib` runs only the unit tests in `math.rs`.
