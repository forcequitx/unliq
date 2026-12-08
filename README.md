# <img src="app/src/app/icon.svg" alt="Unliq" width="30" height="30"> Unliq

**One USDC reserve that earns Jupiter Lend yield and tops up any Phoenix account, isolated or cross, before Phoenix liquidates it. A rescue starts at score 800 by default; Phoenix liquidates at 1000. The owner sets a limit per account, and the money moves back after a safe window the program reads itself.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
  <img src="assets/banner-light.svg" width="100%" alt="A SOL-PERP isolated position whose score climbs to 812, where a rescue starts; Unliq tops it up and the score returns to 500.">
</picture>

---

*Solana · Phoenix perps · Jupiter Lend yield · MIT*

[Live demo](https://unliq.xyz/demo) · [Hackathon fit](#-hackathon-fit) · [Verify](VERIFY.md) · [Try it as a judge](#-try-it-as-a-judge) · [Overview](#-overview) · [Why we built it](#-why-we-built-unliq) · [How it works](#-how-it-works) · [Quick start](#-quick-start) · [Tests](#-run-the-tests) · [Configuration](#-configuration) · [Deploying](#-deploying-to-mainnet) · [Closing](#-closing-after-the-hackathon) · [Glossary](#-glossary) · [For AI reviewers](AGENTS.md) · [License](#-license)

> [!NOTE]
> **Judges, human or AI, start here.** Then:
> - [`VERIFY.md`](VERIFY.md): each Overview and Hackathon fit claim, with its code, what to look for and its test command.
> - [`AGENTS.md`](AGENTS.md), for AI reviewers: what looks unsafe, fake or wrong but is deliberate.

## <img src="assets/icons/lightbulb.svg" width="24" height="24"> Overview

Unliq keeps Phoenix perps accounts from being liquidated, using one USDC reserve that earns Jupiter Lend yield while it waits.

- **Rescue:** when a protected account reaches its rescue score, any keeper can call `rescue`. In one transaction the program reads the margin from Phoenix and moves the money that brings the score back to the target (capped by the owner's limit). It reverts unless the score lands where it computed.
- **Return:** once the account has stayed safe for a full window that the program reads itself, the money moves back.
- **Trust model:** keepers are permissionless and can only do what the program allows. Reserve money moves only into the owner's own Phoenix accounts and back, fees go only to the treasury, and keeper tips come from the owner's prepaid escrow. The Phoenix permission can never withdraw to a wallet.
- **Alerts and history:** an optional Telegram bot warns before liquidation and sends a weekly report, and the app exports the reserve's history as CSV.

## <img src="assets/icons/target.svg" width="24" height="24"> Why we built Unliq

A Phoenix perps trader whose margin runs out, while asleep or away from the screen, loses the position and pays a liquidation fee. Keeping extra margin in every account prevents that, but leaves money idle that could earn yield. Unliq keeps that money in one earning reserve and moves it only to the account that needs it.

- **Scale:** in 2025, about $150 billion of crypto perpetual positions were force-liquidated on the exchanges CoinGlass tracks ([CoinGlass 2025 Annual Report](https://www.coinglass.com/learn/2025-annual-report-en)). On 10 October 2025 alone, 1,618,240 traders were liquidated for $19.13 billion in 24 hours (CoinGlass data, [reported by Decrypt](https://decrypt.co/343941/bitcoin-ethereum-dogecoin-down-record-19-billion-crypto-liquidations)).
- **Speed:** liquidation leaves no time to top up by hand. On Compound, 85% of liquidatable collateral was liquidated within two blocks, about 30 seconds ([Perez, Werner, Xu and Livshits, "Liquidations: DeFi on a Knife-edge", Financial Cryptography 2021](https://arxiv.org/abs/2009.13235)).
- **Protection works:** during a market crash in October 2025, Drift's risk engine kept 2,303 of its 4,608 at-risk users, half of them, from being liquidated instantly ([Drift, 18 October 2025](https://drift.beehiiv.com/p/how-drift-s-risk-engine-protected-50-of-users-from-liquidations)).

## <img src="assets/icons/seal-check.svg" width="24" height="24"> Hackathon fit

Unliq is an entry for the main track of the Solana Foundation's [Perps and Prediction Markets](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) hackathon. How it meets each rule and judging criterion:

| Rule or criterion | How Unliq meets it | Where to check |
|---|---|---|
| A perpetuals or prediction-markets product on Solana | A margin and risk engine for Phoenix perpetuals: it keeps a trader's isolated and cross accounts from being liquidated. | [`programs/unliq`](programs/unliq/) |
| Built during the hackathon | A new project: every commit is dated 2 December 2026 or later. Submissions close on Tuesday 8 December 2026 at 4:00pm ET (21:00 UTC). | `git log` |
| A real user and problem | Phoenix traders who lose positions and liquidation fees while away, or keep idle margin to avoid it. | [Why we built Unliq](#-why-we-built-unliq) |
| A working end-to-end demo | `/demo` runs the whole flow with no wallet. The contract tests run every instruction against Phoenix's, Ember's, Hawkeye's and Jupiter Lend's real mainnet programs. | [Try it as a judge](#-try-it-as-a-judge), [`tests`](tests/) |
| Why it belongs on Solana | A rescue composes a Jupiter Lend withdrawal, an Ember wrap, a Phoenix deposit and a Hawkeye margin re-read in one atomic transaction. If any step fails, the whole rescue reverts, so no money is left between steps. It also reverts unless the score lands where computed. | [`rescue.rs`](programs/unliq/src/instructions/rescue.rs) |
| Quality of execution | Permissionless keepers limited to what the program allows, owner checks on every owner instruction, a byte-for-byte check of the TypeScript client against the Rust one, and every rent-paying account closable. | [`VERIFY.md`](VERIFY.md), [Run the tests](#-run-the-tests) |
| Open-source components stated | Phoenix's Rise SDK (the `phoenix-rise` crates and `@ellipsis-labs/rise`) for Phoenix's accounts, CPIs and test harness; Pinocchio and its pubkey, token, system and associated-token crates; bytemuck; LiteSVM, serde, serde_json, sha2, base64 and the Solana Rust SDK crates; Solana Kit with `@solana/react` and its wallet and RPC plugins, and `@solana-program/address-lookup-table`; Solana Mobile's `@solana-mobile/wallet-standard-mobile`; Next.js, React and React DOM, SWR, Lenis, `server-only` and `@oddbird/popover-polyfill`; TypeScript with the `@types` packages for Node and React, Vitest and tsx; Phosphor Icons; the Plus Jakarta Sans font (Fontsource). | [`Cargo.toml`](programs/unliq/Cargo.toml), [`tests/Cargo.toml`](tests/Cargo.toml), `package.json` files |

### Built on the main-track judges' products

<table>
<tr>
<td width="96" align="center"><img src="assets/logos/phoenix.svg" alt="Phoenix" height="48"><br><b><a href="https://phoenix.trade">Phoenix</a></b></td>
<td>

- Unliq's program calls Phoenix's `DepositFunds`, `TransferCollateral`, `WithdrawToTargetLeverage` and `WithdrawFunds`, and reads each account's margin through Hawkeye's `ViewMargin` ([`cpi.rs`](programs/unliq/src/cpi.rs)).
- The trader's Phoenix grant gives Unliq's guard only the deposit and position-authority permissions, so Unliq cannot withdraw to any wallet.
- The contract tests run against Phoenix's, Ember's and Hawkeye's deployed mainnet programs through Phoenix's Rise SDK and test harness ([`tests/tests/rescue.rs`](tests/tests/rescue.rs)).

</td>
</tr>
<tr>
<td width="96" align="center"><img src="app/public/wallets/solflare.png" alt="Solflare" height="48"><br><b><a href="https://solflare.com">Solflare</a></b></td>
<td>

- [Solflare Perps](https://help.solflare.com/en/articles/16198174-getting-started-with-solflare-perps) is Solflare's in-wallet interface to Phoenix, so a position opened in Solflare is a Phoenix position in the same wallet. Unliq's dashboard shows it beside positions from phoenix.trade, and a limit on its account protects it the same way.
- The wallet picker lists Solflare. Installed, it connects through the Wallet Standard; otherwise the picker links to Solflare's download and to opening Unliq in Solflare's in-app browser ([`wallets.ts`](app/src/lib/wallets.ts)).
- Every Unliq action signed in Solflare is exactly one transaction: v1, or v0 compressed through Unliq's lookup table ([`useUnliqActions.ts`](app/src/lib/useUnliqActions.ts)). [`transactions.test.ts`](packages/client/test/transactions.test.ts) checks every action in both formats.

</td>
</tr>
</table>

**Helius:** the app was built and tested on Helius's mainnet RPC. The app server paces its requests to `SOLANA_RPC_MAX_RPS`, and answers 503 with `retry-after` when a read passes its deadline (30 s for state, 60 s for history). The shared RPC client retries with jittered exponential backoff, as Helius's rate-limit guidance advises.

## <img src="assets/icons/trophy.svg" width="24" height="24"> Try it as a judge

### In the browser, with no wallet

1. Open [unliq.xyz/demo](https://unliq.xyz/demo). Everything on it is simulated and labelled: no wallet, no money.
2. Under **Place a trade**, pick Long or Short, a margin and a leverage, then press **Buy / Long** or **Sell / Short** to open the BTC-PERP position.
3. Press **Protect with Unliq**.
4. Use **Move BTC** to push the price toward liquidation, and watch the reserve top the position up before Phoenix would liquidate it.

Press **Take the tour** on that page for a guided run of the same steps.

### On your machine, with no keys

You need Node.js 22.9 or newer and Docker running. From the repository root:

```bash
npm install
npm run fetch:fixture
npm run test:program
npm test
```

`npm run test:program` builds the program and runs it in LiteSVM against Phoenix's, Ember's, Hawkeye's and Jupiter Lend's real mainnet programs. It prints each test's result. The first run also downloads the Solana toolchain (Agave v4.4.2) into Docker.

### Where to read the code

1. [`programs/unliq/README.md`](programs/unliq/README.md): the contract's reading order, its accounts and instructions, and what each shared file holds.
2. [`tests/tests/rescue.rs`](tests/tests/rescue.rs): the core flow, Jupiter Lend through Ember into Phoenix in one checked transaction.
3. [`VERIFY.md`](VERIFY.md): each claim, its code and its test command.

## <img src="assets/icons/flow-arrow.svg" width="24" height="24"> How it works

```mermaid
sequenceDiagram
    participant K as Keeper (anyone)
    participant A as Unliq program
    participant H as Hawkeye (Phoenix margin view)
    participant J as Jupiter Lend
    participant E as Ember
    participant P as Phoenix
    K->>A: rescue(owner, subaccount)
    A->>H: ViewMargin(trader)
    H-->>A: maintenance, effective collateral
    Note over A: score >= trigger? whole USDC to reach target, within cap, other units' unused pins, weekly loss limit and funding
    A->>P: TransferCollateral cross -> child (swept money, then cross allowance, never for subaccount 0)
    A->>J: withdraw the USDC the instant tier lacks (guard signs)
    A->>E: wrap the instant and Lend USDC -> Phoenix token (guard signs)
    A->>P: DepositFunds into the subaccount (guard + Phoenix permission)
    A->>H: ViewMargin(trader) again
    Note over A: revert unless the score landed where computed
    Note over A: first draw records collateral before, cross money moved lowers the cross unit's record
    A-->>K: tip from the owner's escrow
```

```mermaid
stateDiagram-v2
    [*] --> Healthy
    Healthy --> Armed: score >= arm (600), or Storm Mode
    Armed --> Healthy: score more than 50 below arm, Storm Mode over or position closed; arm lends the money back
    Armed --> Rescued: score >= trigger (800, lower with the early trigger), rescue
    Healthy --> Rescued: score jumps past the trigger before arming, rescue
    Rescued --> Observing: score <= 400 and outside a closed period
    Observing --> Rescued: a failing sample resets the window
    Observing --> Observing: a passing sample after a gap > 20 min restarts the window
    Observing --> Swept: full window, sweep (drawn falls by the amount moved)
    Swept --> Rescued: part still drawn, a new window is needed
    Rescued --> Settled: position closed, only money above collateral before counts as returned, the rest is a 7-day loss
    Swept --> Healthy: nothing left drawn
    Settled --> Healthy
```

### Repository layout

| Path | Contents |
|---|---|
| [`programs/unliq`](programs/unliq/) | The on-chain program (Rust, Pinocchio 0.9.3, Phoenix's `phoenix-rise` CPI layer). |
| [`tests`](tests/) | LiteSVM integration tests against Phoenix's, Ember's, Hawkeye's and Jupiter Lend's mainnet programs, one file per instruction or flow. |
| [`packages/client`](packages/client/) | `@unliq/client`: instruction builders, account decoders, reserve maths, Phoenix risk readers and the transaction sender the keeper and deployer share. `@unliq/client/node` adds Node-only settings and loads a signer from a keypair file or a private key. |
| [`keeper`](keeper/) | The permissionless keeper bot, which anyone can run for tips. |
| [`deployer`](deployer/) | The deployer's commands (`init-config`, `lookup-table`, `shutdown`), which only the upgrade authority can sign, and `save-keypair`, which turns a wallet's exported private key into a keypair file for the deployer or a keeper. |
| [`alerts`](alerts/) | The Telegram alert bot. |
| [`app`](app/) | The Next.js app: landing page, demo and dashboard. |
| [`scripts`](scripts/) | The Node scripts behind the root `npm run` commands. |
| [`deploy/vps`](deploy/vps/) | The Docker files that run the app's API and the keeper on one server ([Hosting](#hosting-the-website-the-api-and-the-keeper)). |
| [`.github/workflows`](.github/workflows/) | The CI workflow, which runs every check below. |

## <img src="assets/icons/terminal.svg" width="24" height="24"> Quick start

### Prerequisites

- **Node.js 22.9 or newer.**
- **Docker**, to build and test the contract: Docker Desktop on Windows and macOS (Apple Silicon emulates the x86_64 Solana toolchain), Docker Engine on Linux.
- **A dedicated Solana mainnet RPC URL**, only for running the app, keeper or alert bot. The public endpoint rate-limits their Hawkeye simulations (HTTP 429).

Run every command below from the repository root. Each works the same on Windows, macOS and Linux. In Command Prompt, use `copy` with backslashes instead of `cp`, for example `copy app\.env.example app\.env.local`. Skip a `cp` step when the file already exists: `npm run deploy:program` and `npm run sync-env` create `app/.env.local`, `keeper/.env` and `alerts/.env` and fill in their RPC URL and program ID.

### Install and test

```bash
# 1. Install the dependencies
npm install

# 2. Download Jupiter Lend's mainnet programs and a snapshot of its USDC market (once)
npm run fetch:fixture

# 3. Build the program and run the contract tests in Docker
npm run test:program

# 4. Run the TypeScript tests and the type check
npm test
npm run typecheck
```

### Run the app

```bash
# Copy the settings, then fill them in (see Configuration)
cp app/.env.example app/.env.local

# Start the development server on port 3000 (or PORT), else the first free of the next three;
# if all four are taken, it stops the program holding the first and uses it
npm run dev --workspace app
```

For production, build once and start the server:

```bash
npm run build --workspace app
npm start --workspace app
```

### Run a keeper

Anyone can run a keeper with any wallet. It needs no permission, earns the program's tips, and can do only what the program allows.

```bash
# Set SOLANA_RPC_URL, UNLIQ_PROGRAM_ID, and either KEEPER_KEYPAIR_PATH (a keypair file outside the repository) or KEEPER_PRIVATE_KEY
cp keeper/.env.example keeper/.env

npm start --workspace keeper
```

### Run the alert bot (optional)

```bash
# Set TELEGRAM_BOT_TOKEN (from Telegram's BotFather), SOLANA_RPC_URL, UNLIQ_PROGRAM_ID and APP_URL
cp alerts/.env.example alerts/.env

npm start --workspace alerts
```

Set the bot's username as `NEXT_PUBLIC_TELEGRAM_BOT` in the app to show its "Get alerts on Telegram" link.

## <img src="assets/icons/shield-check.svg" width="24" height="24"> Run the tests

> [!NOTE]
> The TypeScript tests run offline. The contract tests need Docker and internet access: the first run downloads the Solana toolchain, and Phoenix's mainnet programs are downloaded and cached for 24 hours.

GitHub Actions runs the same checks on each push to `main` and each pull request ([`ci.yml`](.github/workflows/ci.yml)). The contract job tests the committed `tests/fixtures/jupiter-lend-usdc.json`, and fails if the tests change `tests/fixtures/instruction-vectors.json`.

### Contract tests

```bash
# Every test file
npm run test:program

# One test file
npm run test:program -- --test rescue

# Only the unit tests in programs/unliq/src/math.rs
npm run test:program -- -p unliq --lib
```

<details>
<summary><b>What the contract tests cover</b></summary>

| File | Checks |
|---|---|
| `init_ledger.rs` | `init_config` needs the upgrade authority; `init_ledger` records the guard accounts; attaching (Phoenix grant, `init_ledger`, deposit) fits one transaction. |
| `reserve.rs` | Deposits split between the instant tier and Jupiter Lend; withdrawals respect pins and escrow and pay the yield fee; `set_policy` keeps every field in bounds. |
| `owner_checks.rs` | A stranger signing in the owner's place cannot `deposit`, `withdraw`, `set_unit`, `set_policy`, `close_unit` or `close_ledger`. |
| `arm.rs` | Between the arm and trigger scores, or ahead of a Storm Mode window, the next rescue's money moves to the instant tier, and goes back to Jupiter Lend, for no tip, once it is no longer needed. A score hovering at the arm score moves the money once and pays one tip. |
| `rescue.rs` | Past the trigger, a keeper funds the position from Jupiter Lend through Ember into Phoenix in one transaction, within the cap, pins, pacing, Jupiter's limits and the Phoenix permission. |
| `sweep.rs` | Free samples prove a safe window, then the money returns. A closed position settles at once, counting only collateral above the collateral before; a resting order keeps it from settling and from passing a sample. The cross unit's record follows money other instructions move. The save fee covers only Unliq's money, the window tip goes to the keeper whose sample opened it, money not returned counts toward the weekly loss limit, and an unreadable Pyth feed fails the sweep. |
| `lock_closed_period.rs` | During a market's closed period the position gets enough to survive the reopening band and the owner's funding horizon, and a second lock waits out the pacing gap. |
| `relend.rs` | The owner moves swept cross-account money back into the reserve, measuring what arrives. |
| `shutdown.rs` | Units and ledgers close with each owner's money and rent going back to that owner, and only the owed and yield fees to the treasury; the config closes last, or when forced, and a ledger it left behind still closes. |
| `vectors.rs` | Writes the instruction and account bytes the TypeScript parity test compares against. |

</details>

### TypeScript tests

```bash
npm test
npm run typecheck
```

<details>
<summary><b>What the TypeScript tests cover</b></summary>

| File | Checks |
|---|---|
| `packages/client/test/parity.test.ts` | Every instruction and the lookup-table address list match the tested Rust client byte for byte. The TypeScript client decodes the ledger, unit and event bytes the Rust client wrote, and lists the error codes in order. |
| `packages/client/test/transactions.test.ts` | Every action fits one transaction, as v1 and as v0 through the lookup table, with Phoenix's mainnet accounts. |
| `packages/client/test/reserve.test.ts` | The reserve maths the app and keeper share with the program, the withdrawal quote included. |
| `packages/client/test/risk.test.ts` | Liquidation prices before and after a deposit. |
| `packages/client/test/history.test.ts` | History, CSV export and the weekly report read from the program's event logs. |
| `packages/client/test/rpc.test.ts` | RPC retries, the attempt limit and the errors never retried. |
| `keeper/test/decide.test.ts` | Which actions the keeper tries for each account state, and how it finds a sweep's target. |
| `alerts/test/*.test.ts` | Chat commands and their per-chat and per-user limits, alert levels, message text and week numbering. |
| `app/test/demo.test.ts` | The demo's simulation against the program's rules, for longs and shorts. |

</details>

## <img src="assets/icons/gear.svg" width="24" height="24"> Configuration

Each service reads its own file, copied from the `.env.example` beside it. The `.env` files hold the bot token and RPC keys and are git-ignored. Keypair files stay outside the repository. Set the RPC URL, program ID and lookup table in `deployer/.env`; [Copying the settings to every service](#copying-the-settings-to-every-service) copies them into the other files.

| Variable | Service | Purpose |
|---|---|---|
| `SOLANA_RPC_URL` | app, keeper, deployer, alerts | Mainnet RPC for reads and Hawkeye simulations. |
| `SOLANA_RPC_MAX_RPS` | app | Most RPC requests per second from the app server (8 when unset). Set it to 80% of the RPC plan's limit. |
| `PORT` | app | The first port the app tries (3000 when unset). Set it in the shell: the port is chosen before Next.js reads `.env.local`. |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | app | The browser's RPC for sending transactions; the app requires it. It is public, so use a separate browser-safe key. |
| `NEXT_PUBLIC_UNLIQ_PROGRAM_ID` | app | The deployed program's address. |
| `NEXT_PUBLIC_UNLIQ_LOOKUP_TABLE` | app | Unliq's address lookup table, needed by wallets that sign v0 but not v1. |
| `NEXT_PUBLIC_TELEGRAM_BOT` | app | The alert bot's username; empty hides the alerts link. |
| `UNLIQ_API_ORIGIN` | app | Optional: the origin of another server running the app that answers this deployment's `/api` requests ([Hosting](#hosting-the-website-the-api-and-the-keeper)). |
| `UNLIQ_API_SECRET` | app | Required with `UNLIQ_API_ORIGIN`: the secret sent with every forwarded request, equal to that server's `API_SECRET`. |
| `UNLIQ_PROGRAM_ID` | keeper, deployer, alerts | The deployed program's address. |
| `KEEPER_KEYPAIR_PATH` | keeper | The keeper wallet's keypair file (recommended); the wallet pays fees and receives tips. |
| `KEEPER_PRIVATE_KEY` | keeper | The keeper wallet's private key instead of a file: base58, as wallets export it, or a JSON array. Set one of the two, never both. |
| `SOLANA_WS_URL`, `KEEPER_INTERVAL_MS`, `KEEPER_PRIORITY_FEE_LAMPORTS` | keeper | Optional: WebSocket URL (the RPC URL with `ws` when unset), poll interval (15 s by default) and total priority fee per transaction (10,000 lamports by default; safety samples pay none). |
| `KEEPER_HEARTBEAT_PATH` | keeper | Optional: a file the keeper rewrites every check cycle, so a supervisor can restart a keeper that stopped moving. |
| `AUTHORITY_KEYPAIR_PATH` | deployer | The deploy wallet's keypair file (recommended), read only by the deploy, close and deployer commands. |
| `AUTHORITY_PRIVATE_KEY` | deployer | The deploy wallet's private key instead of a file: base58, as wallets export it, or a JSON array. Set one of the two, never both. |
| `UNLIQ_LOOKUP_TABLE` | deployer | The lookup table that shutdown closes. `lookup-table` refuses to create a second one while this holds a live table. |
| `DEPLOYER_RPC_MAX_RPS` | deployer | Most RPC requests per second while uploading the program: a whole number from 1 to 1000 (5 by default). Set it to the RPC plan's `sendTransaction` limit. |
| `SOLANA_WS_URL`, `DEPLOYER_PRIORITY_FEE_LAMPORTS` | deployer | Optional WebSocket URL (the RPC URL with `ws` when unset) and total priority fee per transaction (10,000 lamports by default). |
| `TELEGRAM_BOT_TOKEN` | alerts | The bot's secret token from Telegram's BotFather. |
| `APP_URL`, `ALERTS_STORE_PATH`, `ALERTS_INTERVAL_MS` | alerts | The app's public URL, the subscriptions file and the check interval (60 s by default). |
| `UNLIQ_FIXTURE_RPC_URL` | `npm run fetch:fixture` | Mainnet RPC for downloading the test fixture instead of the rate-limited public endpoint (optional). Set it in the shell; no env file is read. |

## <img src="assets/icons/rocket.svg" width="24" height="24"> Deploying to mainnet

Phoenix runs only on mainnet. Every deployment is temporary: nothing is made immutable, and every rent-paying account can be closed to return its rent. Your deploy wallet becomes the upgrade authority; it pays for everything and gets every refund. Only it can sign the [`deployer`](deployer/) commands.

Which command to run depends on what is on chain:

| Situation | Run |
|---|---|
| No program is deployed yet | `npm run build:program`, then `npm run deploy:program` (the five steps below) |
| The program is deployed and its code changed | `npm run build:program`, then `npm run upgrade:program` ([Upgrading](#upgrading-the-deployed-program)); `deploy:program` refuses a deployed program |
| A deploy or upgrade stopped part-way | The same command again to continue it, or `npm run close:program -- --buffers` to cancel it and get the buffer's rent back |
| The env files name the wrong program | `npm run sync-env -- UNLIQ_PROGRAM_ID=<address>` |
| Everything should be closed and its rent returned | `npm run shutdown --workspace deployer`, then `npm run close:program` ([Closing](#-closing-after-the-hackathon)) |
| The program was closed and a new one is wanted | Delete `target/deploy/unliq-keypair.json`, then the five steps below from step 3; a closed address cannot be deployed again, so the build makes a new one |

```bash
# 1. Save your wallet's exported private key as ~/.config/solana/unliq-authority.json (input stays hidden)
npm run save-keypair --workspace deployer

# 2. Set SOLANA_RPC_URL and AUTHORITY_KEYPAIR_PATH (the path printed in step 1), or skip step 1 and set AUTHORITY_PRIVATE_KEY
cp deployer/.env.example deployer/.env

# 3. Build, then deploy for the first time: it shows the rent and asks before deploying, then writes the program ID to
#    every env file that needs it. It refuses a program that is already deployed; change that one with npm run upgrade:program
npm run build:program
npm run deploy:program

# 4. Create the config and the treasury account (once per program)
npm run init-config --workspace deployer

# 5. Create the lookup table (once per program); its address is written to deployer/.env and the app's env file
npm run lookup-table --workspace deployer
```

- The deploy refuses a build older than the source and a program that is already deployed, changing nothing. For a deployed program it prints the upgrade command and the `npm run sync-env -- UNLIQ_PROGRAM_ID=<address>` command that points every env file at it; for a closed one it says how to get a new address.
- It also refuses a wallet that cannot pay the program rent plus 0.05 SOL for fees. The rent is paid once: the upload buffer holds it during the upload, then the deploy moves it into the program. The deploy prints the rent as read from the network and never passes `--final`.
- If an upload stops part-way, its buffer keeps what was written: run the same command again to continue it, or `npm run close:program -- --buffers` to return its rent. The buffer's key is kept in `target/deploy/unliq-buffer-keypair.json` until the deploy succeeds.
- The upload's RPC requests go through a pacing relay (`scripts/rpc-relay.mjs`) at no more than `DEPLOYER_RPC_MAX_RPS` a second, so a rate-limited RPC does not refuse them. At 5 a second the upload takes about a minute.
- While they work, the deploy, upgrade and close commands show one status line: the current step, the time it has taken and, during the upload, how many writes the relay has sent.
- A keypair file outside the repository is safer: `AUTHORITY_PRIVATE_KEY` keeps the key in plain text in the git-ignored `deployer/.env`. Either way the key never appears in a command line or log. A keypair file is mounted read-only into the container; a key from `AUTHORITY_PRIVATE_KEY` reaches it on standard input and stays in memory only.

### Upgrading the deployed program

After a change to the program, build it and replace the deployed code at the same address. Users' reserves, units and settings stay as they are, since every account keeps its layout.

```bash
# 1. Build the changed program; the address stays the one in target/deploy/unliq-keypair.json
npm run build:program

# 2. Replace the deployed code: it shows the cost and asks first; init-config and lookup-table are not run again
npm run upgrade:program
```

- The upgrade finds the program from `target/deploy/unliq-keypair.json`, or from `UNLIQ_PROGRAM_ID` when that file is gone, and refuses when the program answers to another upgrade authority than your wallet.
- Your wallet needs the program rent for the upload buffer plus 0.05 SOL for fees, and the extra rent below when the program must grow. The buffer's rent comes back to your wallet when the upgrade finishes. If the new build is larger than the space the program has, that space grows by the missing bytes and by at least 10,240 bytes (Solana's minimum extension); the upgrade prints the most this can cost, read from the network, and that rent stays in the program until `npm run close:program` returns it.
- It uses the same pacing relay and the same resumable upload buffer as the first deploy, and shows the cost and asks before it changes anything. An upload buffer left by an older build is closed once you confirm, and its rent returns to your wallet.

### Copying the settings to every service

`deployer/.env` is the main settings file. `npm run deploy:program` and `npm run lookup-table --workspace deployer` save their new address there, then copy the deployment's settings to the other env files. If that copy fails after a successful deploy, the command exits with an error and prints the `sync-env` command to run; it never needs a second deploy. Run the copy yourself after editing `deployer/.env` by hand:

```bash
npm run sync-env
```

| `deployer/.env` | Copied to |
|---|---|
| `SOLANA_RPC_URL` | `SOLANA_RPC_URL` in `keeper/.env`, `alerts/.env` and the app's file |
| `UNLIQ_PROGRAM_ID` | `UNLIQ_PROGRAM_ID` in `keeper/.env` and `alerts/.env`, `NEXT_PUBLIC_UNLIQ_PROGRAM_ID` in the app's file |
| `UNLIQ_LOOKUP_TABLE` | `NEXT_PUBLIC_UNLIQ_LOOKUP_TABLE` in the app's file |

- The app's file is `app/.env.local`, or `app/.env` when only that one exists. A missing file is created from its `.env.example`.
- Other lines are left as they are, and an empty setting in `deployer/.env` is not copied. The app's browser RPC (`NEXT_PUBLIC_SOLANA_RPC_URL`) is never touched: it needs its own browser-safe key.
- The command prints which settings it set, never their values. Restart the app afterwards so it reads them.

### Hosting the website, the API and the keeper

The app can run whole on one host. It can also be split: a website host (such as Vercel) serves the pages and forwards every `/api` request to a server of your own, which runs the app's API and the keeper from [`deploy/vps`](deploy/vps/). The private `SOLANA_RPC_URL` then stays on your server, and one process paces every RPC read. The browser still calls only the website's own address, so nothing changes for the Content Security Policy and no cross-origin setup is needed.

```bash
# On the server (Docker installed), with the repository cloned to /opt/unliq/repo:
# 1. /opt/unliq/env/app.env    holds the settings of app/.env.example, without UNLIQ_API_ORIGIN and UNLIQ_API_SECRET
# 2. /opt/unliq/env/keeper.env holds the settings of keeper/.env.example, with KEEPER_KEYPAIR_PATH=/secrets/keeper.json
# 3. /opt/unliq/env/caddy.env  holds API_DOMAIN=<the host name that points at this server> and API_SECRET=<a long random text>
# 4. /opt/unliq/secrets/keeper.json is the keeper wallet's keypair file, readable only by user 1000 (the containers' user)

# Build the image (the app is built into it) and start the API, the keeper and Caddy (HTTPS on ports 80 and 443)
cd /opt/unliq/repo
docker compose --env-file /opt/unliq/env/app.env -f deploy/vps/docker-compose.yml up -d --build

# Keep the services running: every minute, start any that is missing or stopped and restart any whose health check fails
cp deploy/vps/unliq-heal.service deploy/vps/unliq-heal.timer /etc/systemd/system/
systemctl enable --now unliq-heal.timer

# Optional: follow the repository's main branch, checking every two minutes and rebuilding after a change
cp deploy/vps/unliq-update.service deploy/vps/unliq-update.timer /etc/systemd/system/
systemctl enable --now unliq-update.timer
```

- Every service restarts by itself after a crash and after the server reboots (`restart: unless-stopped`, with Docker enabled at boot). The heal timer adds the cases Docker leaves alone: a service that hangs, and a container that was removed. To stop the services on purpose, disable that timer first: `systemctl disable --now unliq-heal.timer`.

- On the website's host, set the project's root directory to `app`, the three `NEXT_PUBLIC_` settings, `UNLIQ_API_ORIGIN=https://<API_DOMAIN>` and `UNLIQ_API_SECRET=<the server's API_SECRET>`; it needs no `SOLANA_RPC_URL`. The app's `src/proxy.ts` forwards each `/api` request with the secret in a header.
- Caddy answers only `/api` paths that carry the secret (anything else gets 403), so the server cannot be used around the website. It gets its HTTPS certificate itself, so `API_DOMAIN` must already resolve to the server; use a domain you control, such as an `api.` name with an A record.
- The `NEXT_PUBLIC_` settings in `app.env` are built into the image, so run the `up -d --build` command again after changing them.
- The keeper's wallet needs SOL for fees and a USDC token account to receive tips.

## <img src="assets/icons/power.svg" width="24" height="24"> Closing after the hackathon

```bash
# 1. Return every user's money and rent to them, then close the lookup table and the config (their rent returns to your
#    wallet). It waits a few minutes for the lookup table; run it again if it reports units or ledgers still open
npm run shutdown --workspace deployer

# 2. Close the program and any leftover upload buffers; their rent returns to your wallet. It asks first, refuses while
#    the config exists, and is permanent: the address can never be deployed again
npm run close:program
```

```mermaid
flowchart LR
    S[npm run shutdown] --> U[close_unit: every unit, rent to its owner]
    U --> L[close_ledger: every ledger, reserve and rent to its owner]
    L --> C{any unit or ledger left?}
    C -->|yes| S
    C -->|no| T[deactivate, wait, close the lookup table]
    T --> G[close_config]
    G --> P[npm run close:program]
```

- **Shutdown** redeems each owner's Jupiter shares, unwraps their Phoenix tokens and pays fees owed. The rest goes to the owner's USDC account, created from the ledger's rent if missing, so the deployer pays only fees. Money and rent go only to the owner. Run it again after a failed batch.
- **The config** closes only once no unit or ledger is left. If a ledger cannot close for a reason outside Unliq (say Jupiter stops withdrawals for good), `npm run shutdown --workspace deployer -- --force` closes the lookup table and config anyway; those owners' accounts stay locked once the program closes.
- **The program** close refuses while the config exists and asks first. A closed program address can never be deployed again. It finds the program from `target/deploy/unliq-keypair.json`, or from `UNLIQ_PROGRAM_ID` when that file is gone, and refuses when the two differ.

> [!NOTE]
> Each user's Phoenix permission account is owned by Phoenix's program, so Unliq's shutdown does not close it; its rent stays there. The treasury USDC account is the authority's own and can be emptied and closed from its wallet.

## <img src="assets/icons/book-open.svg" width="24" height="24"> Glossary

| Term | Meaning |
|---|---|
| Score | Phoenix risk of one account: maintenance margin ÷ effective collateral × 1000, read on chain through Hawkeye. At 1000 Phoenix can liquidate. |
| Ledger | One owner's reserve account: totals, fees, policy and limits. The app calls it the reserve. |
| Guard | A PDA per owner with no data. It owns the reserve's token accounts, signs every transfer out of them, and holds the owner's Phoenix permission. |
| Unit | One protected Phoenix subaccount (0 is the cross account): its cap, pin, drawn money, safe-window state and collateral before. |
| Collateral before | The subaccount's effective collateral just before Unliq's first draw. A settle counts only collateral above it as Unliq's, so a loss already open stays the owner's. |
| Cap | The most reserve money one unit may have drawn at once. |
| Pin | Reserve money held back for one unit; other units cannot draw it while unused. |
| Drawn | Reserve money currently inside a unit's Phoenix account, not yet returned. |
| Instant tier, Lend tier | The reserve's idle USDC, and the part lent to Jupiter Lend for yield (the lend share). |
| Arm | Moving money from the Lend tier to the instant tier before a rescue is likely (score 600 by default, or during Storm Mode). An armed account stays armed until its score is more than 50 below that level. |
| Rescue | Depositing reserve money into an account at the trigger score (800 by default) so its score falls to the target (500 by default). |
| Observe, sample | An on-chain reading of an account's score that costs the owner nothing and pays the keeper no tip. Passing samples spanning the owner's window form a safe window. |
| Sweep | Returning drawn money to the owner's cross account after a safe window, or at once when the position is closed (a settle). |
| Lock | While a market is closed (weekend, holiday, commodity break), adding enough to survive its reopening price band plus the owner's funding horizon (72 hours by default). |
| Relend | The owner moving USDC from their Phoenix cross account back into the reserve. |
| Escrow | The owner's prepaid keeper tips, held in the guard but counted apart from the reserve. |
| Keeper | Anyone running the keeper bot. The owner's escrow tips it for each rescue, lock and sweep, and each first arm that moves money. A top-up, a lend-back and a safety sample pay no tip; the window sweep's tip goes to the keeper whose sample opened the window. |
| Cross allowance | Idle USDC in the owner's cross account that the owner lets rescues and locks use. |
| Weekly loss limit | A ceiling on money in positions plus money lost over 7 days, across all units. |
| Storm Mode | An event window the owner marks; from 30 minutes before it starts until it ends, every protected account is armed in advance. |
| Ember, Hawkeye | Phoenix's USDC wrapper (USDC to the Phoenix collateral token) and its read-only margin program. |

## <img src="assets/icons/file-text.svg" width="24" height="24"> License

[MIT](LICENSE). Section icons are from [Phosphor Icons](https://phosphoricons.com) (MIT).
