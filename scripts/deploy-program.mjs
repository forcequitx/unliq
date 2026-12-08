/** Deploys the program, upgradeable and never with --final, so it can be closed later and its rent recovered; with `--upgrade`, it
replaces a deployed program's code at the same address instead. Refuses a stale build or a wallet that cannot cover the cost; a stopped
upload keeps its buffer, so running it again continues. Usage: npm run deploy:program, or npm run upgrade:program */

import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  PROGRAM_KEYPAIR,
  PROGRAM_SO,
  RELAY_URL,
  REPOSITORY_DIR,
  capture,
  captureAsync,
  confirm,
  deployerSettings,
  fail,
  programAddress,
  relayProgress,
  requireDocker,
  startStatus,
  startToolchain,
} from "./solana-toolchain.mjs";
import { syncEnv } from "./sync-env.mjs";

/** Lamports kept for the upload's transaction fees on top of the rents. */
const FEE_MARGIN_LAMPORTS = 50_000_000;
/** The upload buffer's keypair, kept between runs so a stopped upload continues into the same buffer. It only names the account,
whose authority is the deploy wallet, so deleting it never loses money; it is deleted once the deploy or upgrade succeeds. */
const BUFFER_KEYPAIR = join(REPOSITORY_DIR, "target", "deploy", "unliq-buffer-keypair.json");
const BUFFER_KEYPAIR_IN_CONTAINER = "target/deploy/unliq-buffer-keypair.json";
/** Rounds of re-signing for upload writes still unconfirmed when their blockhash expires (about a minute each). The CLI's default
of 5 cannot finish an upload through an RPC that allows only a few requests a second. */
const MAX_SIGN_ATTEMPTS = 50;
/** Seconds the CLI waits for one RPC answer: the upload's writes queue in the pacing relay, so the CLI's default of 30 is too short. */
const CLI_RPC_TIMEOUT_SECS = 120;
/** The upgradeable loader's ProgramData header and Program account size, in bytes. */
const PROGRAM_DATA_HEADER_BYTES = 45;
const PROGRAM_ACCOUNT_BYTES = 36;
/** The fewest bytes the loader extends a deployed program's ProgramData account by (SIMD-0431), and the largest size of any account. */
const MINIMUM_EXTEND_BYTES = 10_240;
const MAX_ACCOUNT_BYTES = 10 * 1024 * 1024;
/** Width of the label column in the cost summary: the longest label, its colon and a space. */
const LABEL_WIDTH = 20;
/** Roughly the program bytes one upload write carries (a 1,232-byte transaction less its signature, keys and headers); used only
to estimate how many writes an upload takes for the status line. */
const WRITE_CHUNK_BYTES = 1_000;
const PROGRESS_POLL_MS = 1_000;

const upgrading = process.argv.includes("--upgrade");
const command = upgrading ? "npm run upgrade:program" : "npm run deploy:program";

/** Writes a new buffer keypair in the Solana CLI's format (32-byte seed, then 32-byte public key) unless one is kept already;
returns whether it wrote one. */
function keepBufferKeypair() {
  if (existsSync(BUFFER_KEYPAIR)) return false;
  const { d, x } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  writeFileSync(BUFFER_KEYPAIR, JSON.stringify([...Buffer.from(d, "base64url"), ...Buffer.from(x, "base64url")]), { mode: 0o600 });
  return true;
}

/** Newest modification time among the files that make up the program, including the workspace's release profile. */
function newestSourceTime() {
  const files = [join(REPOSITORY_DIR, "Cargo.toml"), join(REPOSITORY_DIR, "Cargo.lock"), join(REPOSITORY_DIR, "programs", "unliq", "Cargo.toml")];
  const sourceDir = join(REPOSITORY_DIR, "programs", "unliq", "src");
  for (const entry of readdirSync(sourceDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) files.push(join(entry.parentPath, entry.name));
  }
  return Math.max(...files.map((file) => statSync(file).mtimeMs));
}

const sol = (lamports) => `${(Number(lamports) / 1e9).toFixed(4)} SOL`;

let built;
try {
  built = statSync(PROGRAM_SO).mtimeMs;
} catch {
  fail("target/deploy/unliq.so is missing; run npm run build:program first.");
}
if (newestSourceTime() > built) fail("target/deploy/unliq.so is older than the program source; run npm run build:program first.");
if (!upgrading && !existsSync(PROGRAM_KEYPAIR)) fail("target/deploy/unliq-keypair.json (it fixes the program address) is missing; run npm run build:program first.");
const { rpcUrl, rpcMaxRps, programIdSetting, authority: authorityKey } = deployerSettings();
requireDocker();
const bufferKeypairCreated = keepBufferKeypair();

console.log("Starting the Solana toolchain in Docker.");
const toolchain = startToolchain({ authority: authorityKey, env: { SOLANA_RPC_URL: rpcUrl }, relayMaxRps: rpcMaxRps });
const keyFile = toolchain.keyFile;
const programId = upgrading ? programAddress(toolchain, programIdSetting) : capture(toolchain, "solana address -k target/deploy/unliq-keypair.json", "Could not read the program address.");
const authority = capture(toolchain, `solana address -k ${keyFile}`, "The authority key (AUTHORITY_KEYPAIR_PATH or AUTHORITY_PRIVATE_KEY) is not a valid Solana keypair.");
const bufferId = capture(toolchain, `solana address -k ${BUFFER_KEYPAIR_IN_CONTAINER}`, "Could not read the upload buffer's address.");

const lamportsFrom = (text) => BigInt(text.replace(/[^0-9]/g, ""));
const readRpc = (command) => captureAsync(toolchain, command, "Could not read from the RPC; nothing was changed. Try again.");
const size = statSync(PROGRAM_SO).size;
const status = startStatus();
status.set("Reading the program and your wallet");

/** For an upgrade, the deployed program's ProgramData balance and size; it must exist and answer to this wallet. A first deploy needs
the address empty: only the exact not-found answer counts, since a network error prints "AccountNotFound" with more text after it. */
let programDataLamports = 0n;
let programDataBytes = 0;
if (upgrading) {
  const shown = await toolchain.runAsync(`solana program show ${programId} --output json-compact --keypair ${keyFile} --url "$SOLANA_RPC_URL"`);
  if (!shown.ok) {
    toolchain.stop();
    const missing = shown.output === `Error: Unable to find the account ${programId}`;
    fail(missing ? `No program is deployed at ${programId}; deploy it with npm run deploy:program.` : `Could not read the program from the RPC; nothing was changed. Try again.\n${shown.output}`);
  }
  const program = JSON.parse(shown.stdout);
  if (program.authority !== authority) {
    toolchain.stop();
    fail(`Program ${programId} answers to upgrade authority ${program.authority ?? "none"}, not this wallet (${authority}); nothing was changed.`);
  }
  programDataLamports = BigInt(program.lamports);
  programDataBytes = program.dataLen + PROGRAM_DATA_HEADER_BYTES;
} else {
  const lookup = await toolchain.runAsync(`solana account ${programId} --url "$SOLANA_RPC_URL"`);
  if (lookup.ok) {
    const shown = await toolchain.runAsync(`solana program show ${programId} --url "$SOLANA_RPC_URL"`);
    toolchain.stop();
    /** A keypair kept from an earlier run may name a buffer that still holds an upload, so only one written by this run is deleted. */
    if (bufferKeypairCreated) rmSync(BUFFER_KEYPAIR, { force: true });
    /** A closed program leaves its address taken for good, and the CLI's `program show` says so. */
    if (/has been closed/.test(shown.output)) {
      fail(
        `Program ${programId} was closed, and a closed address can never be deployed again; nothing was changed.\nTo deploy at a new address: delete target/deploy/unliq-keypair.json, run npm run build:program (it makes a new address), then run npm run deploy:program again.`,
      );
    }
    fail(
      `Program ${programId} is already deployed, so there is nothing to deploy; nothing was changed.\n- To replace its code with this build, run: npm run upgrade:program\n- To point the settings files at it, run: npm run sync-env -- UNLIQ_PROGRAM_ID=${programId}`,
    );
  }
  if (lookup.output !== `Error: AccountNotFound: pubkey=${programId}`) {
    toolchain.stop();
    fail(`Could not read the program address from the RPC; nothing was changed. Try again.\n${lookup.output}`);
  }
}

/** An upload buffer left by a stopped run is continued only when it is the deploy wallet's and sized for this build: the CLI would
also reuse a larger buffer from an older build, and the program would then keep that build's trailing bytes. A buffer of another
size is closed once the run is confirmed; `staleBufferLamports` is the rent that close returns to the wallet. */
const bufferLookup = await toolchain.runAsync(`solana program show ${bufferId} --output json-compact --keypair ${keyFile} --url "$SOLANA_RPC_URL"`);
let resuming = false;
let staleBufferLamports = 0n;
if (bufferLookup.ok) {
  const buffer = JSON.parse(bufferLookup.stdout);
  if (buffer.authority !== authority) {
    toolchain.stop();
    fail(`The upload buffer ${bufferId} belongs to ${buffer.authority}. Close it with that wallet, or delete ${BUFFER_KEYPAIR_IN_CONTAINER} to start a new upload.`);
  }
  if (buffer.dataLen === size) {
    resuming = true;
  } else {
    staleBufferLamports = BigInt(buffer.lamports);
  }
} else if (bufferLookup.output !== `Error: Unable to find the account ${bufferId}`) {
  toolchain.stop();
  fail(`Could not read the upload buffer from the RPC; nothing was changed. Try again.\n${bufferLookup.output}`);
}

const balance = lamportsFrom(await readRpc(`solana balance ${authority} --lamports --url "$SOLANA_RPC_URL"`));
const rentFor = async (bytes) => lamportsFrom(await readRpc(`solana rent ${bytes} --lamports --url "$SOLANA_RPC_URL" | head -n 1`));
const programBytes = size + PROGRAM_DATA_HEADER_BYTES;
const programRent = await rentFor(programBytes);
/** Bytes the CLI extends the ProgramData account by before an upgrade: none when the build fits, else the missing bytes and at
least the loader's minimum, or all the room left under the largest account size when that is less. */
const extendedBytes = upgrading && programBytes > programDataBytes ? Math.max(programBytes - programDataBytes, Math.min(MINIMUM_EXTEND_BYTES, MAX_ACCOUNT_BYTES - programDataBytes)) : 0;
const extendedRent = extendedBytes > 0 ? await rentFor(programDataBytes + extendedBytes) : 0n;
/** The CLI funds the upload buffer with the program's rent. A first deploy moves it into the program and adds the program account's
rent. An upgrade returns the buffer's lamports to the wallet; extending pays what the larger account's rent exceeds its balance by. */
const lastingCost = upgrading
  ? extendedRent > programDataLamports
    ? extendedRent - programDataLamports
    : 0n
  : await rentFor(PROGRAM_ACCOUNT_BYTES);
const needed = (resuming ? 0n : programRent) + lastingCost + BigInt(FEE_MARGIN_LAMPORTS);
status.clear();

const show = (label, text) => console.log(`${(label && `${label}:`).padEnd(LABEL_WIDTH)}${text}`);
show("Program", programId);
if (!upgrading && programIdSetting && programIdSetting !== programId) {
  show("", `(deployer/.env has UNLIQ_PROGRAM_ID=${programIdSetting}; after this deploy every settings file uses ${programId})`);
}
show("Upgrade authority", `${authority} (your wallet; it pays and receives every refund)`);
show("Wallet balance", sol(balance));
if (resuming) show("Stopped upload", `buffer ${bufferId} holds an earlier run's upload of this build; this run continues it`);
if (staleBufferLamports > 0n) show("Old upload buffer", `${sol(staleBufferLamports)} (buffer ${bufferId} was made for an older build; it is closed first and its rent returns to your wallet)`);
if (upgrading) {
  show("Upload buffer", `${sol(programRent)} (${resuming ? "paid by the earlier run" : "paid now"}; returned to your wallet when the upgrade finishes)`);
  const growth = extendedBytes > 0 ? `the program's space grows by ${extendedBytes.toLocaleString("en-US")} bytes` : "the new build fits the program's space";
  show("Extra program rent", `${extendedBytes > 0 ? "at most " : ""}${sol(lastingCost)} (${growth}; returned by npm run close:program)`);
} else {
  show("Program rent", `${sol(programRent + lastingCost)} (${resuming ? `${sol(programRent)} paid by the earlier run, the rest now` : "held by the upload buffer, then the program"}; returned by npm run close:program)`);
}
if (balance + staleBufferLamports < needed) {
  toolchain.stop();
  fail(`The wallet needs at least ${sol(needed)}; add ${sol(needed - balance - staleBufferLamports)} and run this again.`);
}
const question = upgrading ? `${resuming ? "Continue the upload and upgrade" : "Upgrade"} the program now?` : resuming ? "Continue the upload and deploy, upgradeable?" : "Deploy now, upgradeable?";
if (!(await confirm(question))) {
  toolchain.stop();
  fail(`${upgrading ? "Upgrade" : "Deployment"} cancelled; nothing was changed.`);
}
if (staleBufferLamports > 0n) {
  status.set(`Closing the upload buffer ${bufferId}, made for an older build`);
  await captureAsync(toolchain, `solana program close ${bufferId} --keypair ${keyFile} --recipient ${authority} --url "$SOLANA_RPC_URL"`, "Could not close the old upload buffer; nothing else was changed. Try again.");
  status.done(`Closed the old upload buffer; its rent returned to ${authority}`);
}

/** The status line follows the writes the pacing relay has passed on. The count is of transactions the RPC accepted, so it can
pass the estimate when writes are signed again, and a continued upload needs fewer; the percentage therefore stops at 99. */
const uploadStage = resuming ? "Continuing the upload" : "Uploading the build";
const expectedWrites = Math.ceil(size / WRITE_CHUNK_BYTES);
let uploading = true;
status.set(uploadStage);
const progressPoll = setInterval(async () => {
  const progress = await relayProgress(toolchain);
  if (!uploading || !progress) return;
  const repeats = progress.resent > 0 ? `, ${progress.resent} sent again` : "";
  const pause = progress.paused ? ", pausing for the RPC's rate limit" : "";
  const share = Math.min(99, Math.floor((progress.sent / expectedWrites) * 100));
  const counted = resuming || progress.sent >= expectedWrites ? `${progress.sent} writes sent` : `${progress.sent} of about ${expectedWrites} writes (${share}%)`;
  status.set(uploadStage, `· ${counted}${repeats}${pause}`);
}, PROGRESS_POLL_MS);
const programArgument = upgrading ? programId : "target/deploy/unliq-keypair.json";
const deployed = await toolchain.runAsync(
  `solana program deploy target/deploy/unliq.so --program-id ${programArgument} --buffer ${BUFFER_KEYPAIR_IN_CONTAINER} --keypair ${keyFile} --upgrade-authority ${keyFile} --url ${RELAY_URL} --rpc-timeout ${CLI_RPC_TIMEOUT_SECS} --use-rpc --max-sign-attempts ${MAX_SIGN_ATTEMPTS}`,
);
uploading = false;
clearInterval(progressPoll);
if (!deployed.ok) {
  toolchain.stop();
  fail(`${deployed.output}\nThe ${upgrading ? "upgrade" : "deploy"} did not finish. Its upload buffer ${bufferId} keeps what was written: run ${command} again to continue, or npm run close:program -- --buffers to return its rent to ${authority}.`);
}
status.set("Checking the program on chain");
const shownAfter = await toolchain.runAsync(`solana program show ${programId} --keypair ${keyFile} --url "$SOLANA_RPC_URL"`);
status.done(`Uploaded the build and ${upgrading ? "replaced the program's code" : "deployed the program"}`);
if (shownAfter.output) console.log(shownAfter.output);
toolchain.stop();
rmSync(BUFFER_KEYPAIR, { force: true });
if (upgrading) {
  console.log(`Upgraded program ${programId}; its address and accounts are unchanged.`);
} else {
  console.log(`Deployed program ${programId}.`);
  try {
    for (const line of syncEnv({ UNLIQ_PROGRAM_ID: programId })) console.log(line);
    console.log("Next: npm run init-config --workspace deployer.");
  } catch (error) {
    console.error(`The deploy succeeded; only copying the program ID to the settings files failed (${error instanceof Error ? error.message : error}). Do not deploy again. Fix the cause, then run:\nnpm run sync-env -- UNLIQ_PROGRAM_ID=${programId}`);
    process.exitCode = 1;
  }
}
