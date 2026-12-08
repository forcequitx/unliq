# <img src="app/src/app/icon.svg" alt="Unliq" width="30" height="30"> Verify Unliq

**For every judge, human or AI: each claim the README makes, where its proof is in the code, what to look for there, and the command that runs its test.**

---

*Start with the [README](README.md); the claims below come from its [Overview](README.md#-overview) and [Hackathon fit](README.md#-hackathon-fit). AI reviewers should also read [AGENTS.md](AGENTS.md), which lists what looks fake, unsafe or wrong but is deliberate.*

[Before you start](#-before-you-start) · [Verify each claim](#-verify-each-claim) · [Read the results](#-read-the-results)

## <img src="assets/icons/terminal.svg" width="24" height="24"> Before you start

- **Reading only:** every claim can be checked by reading the files linked under it. Claim 10 also rests on Solflare's help page, claim 11 on the git history, and claim 14's Helius use cannot be shown from the code.
- **Running the tests:** you need Node.js 22.9 or newer and Docker running. Run the README's [Install and test](README.md#install-and-test) steps 1 and 2 once (`npm install`, then `npm run fetch:fixture`); then each command below runs on its own from the repository root.

## <img src="assets/icons/magnifying-glass.svg" width="24" height="24"> Verify each claim

**1. A rescue is one atomic transaction that reverts unless the score lands where computed**

> **Code:** [`rescue.rs`](programs/unliq/src/instructions/rescue.rs)<br>
> **Look for:** `view_margin` reads the score before `context.fund` moves money and again after. The instruction returns `PostCheckFailed` when the second score is above `projected_ceiling` (the computed score plus `POST_CHECK_SLACK`), and any error reverts the whole transaction.<br>
> **Test:** [`tests/tests/rescue.rs`](tests/tests/rescue.rs): `rescue_funds_from_jupiter_lend_through_ember_into_phoenix_in_one_transaction` checks that Jupiter Lend and Ember ran in the one rescue transaction and the score landed at most 505 against the 500 target. No test triggers `PostCheckFailed`; read the check.

```bash
npm run test:program -- --test rescue
```

**2. Keepers are permissionless but can only do what the program allows**

> **Code:** [`keeper_context.rs`](programs/unliq/src/instructions/shared/keeper_context.rs)<br>
> **Look for:** `KeeperContext::parse` serves `arm`, `rescue`, `sweep` and `lock_closed_period`. It checks that the unit belongs to the ledger and owner, and that the trader, guard accounts, cross trader, permission and mints are the stored ones. It checks that Phoenix's and Ember's accounts are those programs' own, and that the Hawkeye, token, Jupiter Lend and Jupiter liquidity programs are the expected ones. `observe` runs the unit and Phoenix checks in `ObserveContext::parse` (also in `keeper_context.rs`). `read_reserve` in [`accounting.rs`](programs/unliq/src/instructions/shared/accounting.rs) checks the guard's jlUSDC and Jupiter's lending account, and `lend_withdrawable` there checks Jupiter's vault, liquidity account and supply position before a rescue, lock or arm draws on Jupiter Lend. Each instruction checks its extra accounts: the cross unit must be the owner's subaccount-0 unit address (`drawn_cross_unit`), and `sweep` checks the treasury and window keeper with `require_key`. The program computes every amount and tip. The one number a keeper passes is a sweep's `target_leverage_bps`, and [`sweep.rs`](programs/unliq/src/instructions/sweep.rs) refuses it unless the result passes `SweepMovedTooMuch`, `SweepLeftScoreHigh` and `SweepNotFull`.<br>
> **Test:** [`rescue.rs`](tests/tests/rescue.rs): `rescue_rejects_foreign_accounts` passes another wallet's trader, a fake Hawkeye program and a unit the program does not own, and expects `InvalidAccountAddress`, `InvalidProgramId` and `InvalidAccountOwner`. [`sweep.rs`](tests/tests/sweep.rs): `the_cross_units_record_follows_money_other_instructions_move` passes another unit as the cross unit and expects `InvalidAccountAddress`; `a_sweep_naming_another_window_keeper_is_refused` covers the window keeper. [`arm.rs`](tests/tests/arm.rs) tests only the amounts `arm` computes; `arm` shares the checked `KeeperContext::parse` but has no foreign-account test of its own.

```bash
npm run test:program -- --test rescue --test sweep --test arm
```

**3. Only the owner signs the owner's instructions; reserve money moves only into the owner's own Phoenix accounts and back, fees go only to the treasury, and keeper tips come from the owner's prepaid escrow**

> **Code:** [`deposit.rs`](programs/unliq/src/instructions/deposit.rs), [`withdraw.rs`](programs/unliq/src/instructions/withdraw.rs), [`close_ledger.rs`](programs/unliq/src/instructions/close_ledger.rs), [`owner_reserve_accounts.rs`](programs/unliq/src/instructions/shared/owner_reserve_accounts.rs), [`accounting.rs`](programs/unliq/src/instructions/shared/accounting.rs)<br>
> **Look for:** `deposit.rs` and `withdraw.rs` call `bind` in `owner_reserve_accounts.rs`, which requires the ledger's owner as signer and the config's treasury. `close_ledger.rs` and [`sweep.rs`](programs/unliq/src/instructions/sweep.rs) check the treasury against the config's `treasury_usdc` too, so all four fee-paying instructions pay only the treasury. `withdraw.rs` and `close_ledger.rs` call `require_token_owner`, so money reaches only the owner's own USDC account, whoever signs the close. [`set_unit.rs`](programs/unliq/src/instructions/set_unit.rs) and [`init_ledger.rs`](programs/unliq/src/instructions/init_ledger.rs) derive each unit's `trader` and the ledger's `cross_trader` from the owner's key (`phoenix_trader_address`). Keeper instructions move money only between stored accounts (claim 2): `fund` in [`keeper_context.rs`](programs/unliq/src/instructions/shared/keeper_context.rs) moves a rescue's or lock's money from the cross account or the reserve into the unit's `trader`, and a sweep moves it back to `cross_trader`. [`relend.rs`](programs/unliq/src/instructions/relend.rs) moves money from the cross account into the reserve only when the ledger's owner signs (its `bind`). `pay_tip` in `accounting.rs` pays a keeper at most `ledger.escrow`, the owner's prepaid tips.<br>
> **Test:** [`owner_checks.rs`](tests/tests/owner_checks.rs) signs as a stranger and expects `deposit`, `withdraw`, `set_unit` and `set_policy` to fail with `InvalidAccountAddress`, and `close_unit` and `close_ledger` with `NotUpgradeAuthority`. [`shutdown.rs`](tests/tests/shutdown.rs): `the_owner_closes_a_unit_only_with_nothing_drawn_and_money_goes_only_to_the_owner` expects `InvalidAccountOwner` when the upgrade authority names a stranger's USDC account. [`reserve.rs`](tests/tests/reserve.rs) covers deposits, withdrawals and the yield fee. No test signs `relend` as a stranger; read its `bind`.

```bash
npm run test:program -- --test owner_checks --test reserve --test shutdown
```

**4. Unliq can deposit and move collateral between the owner's Phoenix accounts, never withdraw to a wallet**

> **Code:** `grantPermissionInstructions` in [`instructions.ts`](packages/client/src/instructions.ts); the same bits in [`tests/src/lib.rs`](tests/src/lib.rs)<br>
> **Look for:** the grant sets only `UNLIQ_PERMISSION_BITS`, which is `PHOENIX_DEPOSIT_PERMISSION | PHOENIX_POSITION_AUTHORITY_PERMISSION` (bits 12 and 13 in [`constants.ts`](packages/client/src/constants.ts)), with no withdrawal permission. The program's one `WithdrawFunds` call, in [`relend.rs`](programs/unliq/src/instructions/relend.rs), is signed by the owner, not the guard, and sends the tokens to the owner's own account first.<br>
> **Test:** [`tests/tests/rescue.rs`](tests/tests/rescue.rs): every rescue there runs under a grant of exactly these two bits (`grant_permission_ixs` in `tests/src/lib.rs`), and `revoked_permission_blocks_rescues_and_renewal_restores_them` shows that Phoenix itself refuses the rescue's deposit once the grant is revoked.

```bash
npm run test:program -- --test rescue
```

**5. Money comes back only after a program-read safe window, or once the position is closed**

> **Code:** [`observe.rs`](programs/unliq/src/instructions/observe.rs), [`sweep.rs`](programs/unliq/src/instructions/sweep.rs)<br>
> **Look for:** in `observe.rs`, a sample passes only when the score is at most `SWEEP_PASS_SCORE` (400) and no held market is after hours or reopening. A failing sample resets the window; a passing one after a gap over 20 minutes (`SAMPLE_GAP_LIMIT_SECS`) starts a new one. In `sweep.rs`, `window_complete` requires samples spanning `ledger.sweep_window_secs` and a latest sample no older than `SAMPLE_GAP_LIMIT_SECS`. A closed position (`position_count == 0`, which a resting order keeps above zero) skips the window: `settle_closed` counts as returned (`back_in_cross`) only collateral above `collateral_before`, the effective collateral recorded by the first rescue or lock, and books the rest with `record_loss` toward the weekly loss limit. A cross-account unit (subaccount 0) settles only this way: while it holds positions, `sweep` returns `CrossUnitSettlesWhenClosed`.<br>
> **Test:** [`tests/tests/sweep.rs`](tests/tests/sweep.rs): `one_sample_cannot_prove_a_window`, `failing_samples_and_gaps_reset_the_window`, `a_closed_position_settles_without_a_window_and_the_unit_can_close`, `a_cross_account_unit_settles_only_once_its_positions_are_closed`, `a_rescue_leaves_the_loss_already_open_with_the_owner` and `an_isolated_settle_counts_only_money_above_the_owners_own`

```bash
npm run test:program -- --test sweep
```

**6. Every rent-paying account of the deployment can be closed**

> **Code:** [`close_unit.rs`](programs/unliq/src/instructions/close_unit.rs), [`close_ledger.rs`](programs/unliq/src/instructions/close_ledger.rs), [`close_config.rs`](programs/unliq/src/instructions/close_config.rs), [`shutdown.ts`](deployer/src/shutdown.ts), [`close-program.mjs`](scripts/close-program.mjs), [`deploy-program.mjs`](scripts/deploy-program.mjs)<br>
> **Look for:** `close_unit` and `close_ledger` return each account's rent to its owner, and `close_ledger` also closes the guard's token accounts. `shutdown.ts` (`npm run shutdown --workspace deployer`) closes every unit and ledger, then the lookup table, then the config. `close_config` with `force` set to 1 closes the config even while a ledger is open, so the deployer's rent is never stuck. `close-program.mjs` refuses to close the program while the config exists, and `deploy-program.mjs` never passes `--final`. The treasury is the upgrade authority's own USDC account ([`initConfig.ts`](deployer/src/initConfig.ts) creates it), so its wallet closes it.<br>
> **Test:** [`tests/tests/shutdown.rs`](tests/tests/shutdown.rs): `the_upgrade_authority_returns_every_owner_their_money_and_rent` and `the_config_waits_for_every_ledger_unless_the_upgrade_authority_forces_it`. `shutdown.ts` and the two scripts have no automated test; read them.

```bash
npm run test:program -- --test shutdown
```

**7. The TypeScript client matches the program byte for byte**

> **Code:** [`instructions.ts`](packages/client/src/instructions.ts), [`layouts.ts`](packages/client/src/layouts.ts)<br>
> **Look for:** [`parity.test.ts`](packages/client/test/parity.test.ts) compares every Unliq and Phoenix permission instruction the client builds with what the tested Rust client wrote to [`instruction-vectors.json`](tests/fixtures/instruction-vectors.json) (by [`vectors.rs`](tests/tests/vectors.rs)): program id, data bytes and account list. It compares the lookup-table address list the same way. `covers every vector` fails if the two instruction lists differ. It also decodes the ledger, unit and event bytes written there, and checks that `UNLIQ_ERRORS` lists the variants of [`error.rs`](programs/unliq/src/error.rs) in order. `npm run test:program -- --test vectors` rewrites the committed file, and `git diff tests/fixtures/instruction-vectors.json` then shows whether it was current (CI fails when it was not).<br>
> **Test:** [`parity.test.ts`](packages/client/test/parity.test.ts)

```bash
npm test --workspace packages/client
```

**8. The demo follows the program's rules with no real money**

> **Code:** [`demo.ts`](app/src/lib/demo.ts)<br>
> **Look for:** `demo.ts` imports `score`, `rescueAmount`, `effectiveTrigger`, `formatUsdc` and the program's constants from `@unliq/client` instead of keeping copies. Its only other imports are `./format` (a USDC formatter) and `./terms` (product figures); none is a wallet, RPC or Phoenix reader.<br>
> **Test:** [`app/test/demo.test.ts`](app/test/demo.test.ts)

```bash
npm test --workspace app
```

**9. Unliq is built on Phoenix's on-chain programs**

> **Code:** [`cpi.rs`](programs/unliq/src/cpi.rs)<br>
> **Look for:** calls to Phoenix's `DepositFunds`, `TransferCollateral`, `WithdrawToTargetLeverage` and `WithdrawFunds`, and to Hawkeye's `ViewMargin`.<br>
> **Test:** [`test-program.mjs`](scripts/test-program.mjs) sets `PHOENIX_MAINNET_BPF_PROGRAMS=1`, so the contract tests run these calls against Phoenix's, Ember's and Hawkeye's deployed mainnet programs: `DepositFunds` and `ViewMargin` in [`rescue.rs`](tests/tests/rescue.rs), `WithdrawToTargetLeverage` and `TransferCollateral` in [`sweep.rs`](tests/tests/sweep.rs), `WithdrawFunds` in [`relend.rs`](tests/tests/relend.rs).

```bash
npm run test:program -- --test rescue --test sweep --test relend
```

**10. Positions opened in the Solflare wallet are shown and protected like any Phoenix position**

> **Code:** [`phoenixApi.ts`](app/src/lib/phoenixApi.ts), [`state.ts`](app/src/server/state.ts), [`risk.ts`](packages/client/src/risk.ts)<br>
> **Look for:** `fetchTraderState` in `phoenixApi.ts` reads a wallet's Phoenix accounts from `/v1/trader/state/<wallet>` for display. `/api/state` in `state.ts` takes the subaccounts holding positions from Phoenix's trader snapshot (`tradedSubaccounts` in `risk.ts`), derives each address from the wallet and subaccount index (`phoenixTraderAddress`) and reads its margin on chain. Both look up accounts by wallet only, so the app that opened a position does not matter. [Solflare Perps](https://help.solflare.com/en/articles/16198174-getting-started-with-solflare-perps) is Solflare's in-wallet interface to Phoenix, so its positions are Phoenix accounts of the same wallet.<br>
> **Test:** none in the repository; Solflare's help page is the source for how Solflare Perps works.

**11. Built during the hackathon**

> **Code:** the whole repository<br>
> **Look for:** no commit is dated before 2 December 2026 or after Tuesday 8 December 2026 at 4:00pm ET (21:00 UTC), when the hackathon's submissions close ([hackathon page](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)).<br>
> **Test:** the git history

```bash
git log --reverse --format="%ad %s" --date=short
```

**12. The alert bot warns before liquidation and sends a weekly report, and the app exports the reserve's history as CSV**

> **Code:** [`levels.ts`](alerts/src/levels.ts), [`main.ts`](alerts/src/main.ts), [`history.ts`](packages/client/src/history.ts), [`route.ts`](app/src/app/api/export/route.ts)<br>
> **Look for:** `ALERT_LEVELS` sends Watch at score 700, Danger at 850 and Critical at 950 (Phoenix liquidates at 1000); `nextLevel` alerts each level once and keeps it until the score falls more than 50 below. Once each UTC week, `sendWeeklyReports` (on its own loop, `reportWeekly`) sends each chat a report for every watched wallet with an Unliq reserve, built by `ledgerHistory` from the program's event logs. A sent report is saved at once, so it is never sent twice; a failed one is retried on the next pass. `/api/export` returns `eventsCsv` of the same history as a `text/csv` download.<br>
> **Test:** [`levels.test.ts`](alerts/test/levels.test.ts), [`messages.test.ts`](alerts/test/messages.test.ts) and [`store.test.ts`](alerts/test/store.test.ts) for the levels, messages and UTC week; [`history.test.ts`](packages/client/test/history.test.ts) for the weekly sums and CSV rows.

```bash
npm test --workspace alerts
npm test --workspace packages/client -- history
```

**13. Every Unliq action signed in Solflare is exactly one transaction, as v1 or as v0 through Unliq's lookup table**

> **Code:** [`useUnliqActions.ts`](app/src/lib/useUnliqActions.ts), [`transactions.ts`](packages/client/src/transactions.ts)<br>
> **Look for:** `newestTransactionVersion` picks v1 when the wallet signs it, else v0. The action is refused before signing when the wallet signs neither, or when v0 is chosen without Unliq's lookup table loaded. `planAction` refuses any plan of more than one transaction instead of letting Solana Kit's planner split the action. Solflare connects through the Wallet Standard like any wallet, so the same code signs its actions.<br>
> **Test:** [`transactions.test.ts`](packages/client/test/transactions.test.ts): "every action is one atomic transaction" builds every action as v1 and as v0 with the lookup table and checks each fits one transaction; another test shows an action too large for v0 without the table is refused, not split.

```bash
npm test --workspace packages/client -- transactions
```

**14. The RPC client is paced and retries with jittered exponential backoff, as Helius advises**

> **Code:** [`rpc.ts`](packages/client/src/rpc.ts), [`config.ts`](app/src/server/config.ts), [`state.ts`](app/src/server/state.ts)<br>
> **Look for:** `retryingTransport` retries HTTP 429, server errors and network failures, honours `Retry-After`, and otherwise doubles its wait per attempt with ±25% jitter; client errors and aborted requests are never retried. The app server creates two paced clients in `state.ts`: state reads at `1_000 / (config.rpcMaxRps * (1 - HISTORY_RPC_SHARE))` ms apart and history reads (exports and weekly reports) at `1_000 / (config.rpcMaxRps * HISTORY_RPC_SHARE)`, with `HISTORY_RPC_SHARE` at 0.25, so together at most `SOLANA_RPC_MAX_RPS` requests start a second (8 when unset). A request waits its turn once; its retries run outside the pacing.<br>
> **Test:** [`rpc.test.ts`](packages/client/test/rpc.test.ts) covers the retries, the attempt limit and the cases never retried. The pacing has no test, and Helius use cannot be shown from the repository.

```bash
npm test --workspace packages/client -- rpc
```

## <img src="assets/icons/shield-check.svg" width="24" height="24"> Read the results

- **Contract tests** print a tree: a branch per test file, a green ✓ per passing test and a red ✗ with the failure message per failing one. The closing line gives totals, files and time; a full pass reads `N passed, 0 failed`. After a failure, `Run one again:` lines give the command for each failed file. Terminals without these characters show `+` and `x`, and colours appear only where the terminal supports them.
- **TypeScript tests** print Vitest's summary per package; a full pass reads `Test Files N passed (N)` with no failed count.
- **A failing check:** note the claim number and the test's message. [AGENTS.md](AGENTS.md) lists what is deliberate even when it looks wrong; anything not listed there is worth reporting.
