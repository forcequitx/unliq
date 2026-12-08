/** Runs the Solana toolchain (Agave v4.4.2) in Docker the same way on Windows, macOS and Linux, from any shell: Docker gets an
argument list, never a shell command line, and the container is x86_64 because Agave ships only x86_64 Linux binaries (Apple Silicon
emulates them). Also holds the repository paths, address format and deployer settings that the other root scripts share. */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export const REPOSITORY_DIR = realpathSync.native(join(dirname(fileURLToPath(import.meta.url)), ".."));
export const PROGRAM_SO = join(REPOSITORY_DIR, "target", "deploy", "unliq.so");
export const PROGRAM_KEYPAIR = join(REPOSITORY_DIR, "target", "deploy", "unliq-keypair.json");

const IMAGE = "rust:1-bookworm";
const PLATFORM = "linux/amd64";
const AGAVE_VERSION = "v4.4.2";
const AGAVE_BIN = "/root/.local/share/solana/install/active_release/bin";
const KEY_FILE = "/keys/authority.json";
/** Docker label on every container `startToolchain` starts; its value is the pid of the process that started it. */
const CONTAINER_LABEL = "unliq-toolchain";
const RELAY_IMAGE = "node:22-bookworm-slim";
const RELAY_PORT = 8890;
/** Where the toolchain container reaches the pacing relay (`scripts/rpc-relay.mjs`) when `startToolchain` is given `relayMaxRps`. */
export const RELAY_URL = `http://127.0.0.1:${RELAY_PORT}`;
/** Requests a second the deploy's pacing relay sends when DEPLOYER_RPC_MAX_RPS is unset: within Helius's secure-URL limit and the
sendTransaction limit of its Developer plan, both 5 a second. */
const DEFAULT_RPC_MAX_RPS = 5;
/** The most requests a second DEPLOYER_RPC_MAX_RPS may ask for. */
const RPC_MAX_RPS_LIMIT = 1000;
const INSTALL_AGAVE = `[ -x ${AGAVE_BIN}/solana ] || (curl -sSfL --connect-timeout 20 --max-time 600 https://github.com/anza-xyz/agave/releases/download/${AGAVE_VERSION}/agave-install-init-x86_64-unknown-linux-gnu -o /tmp/agave-install && chmod +x /tmp/agave-install && /tmp/agave-install ${AGAVE_VERSION} >/dev/null)`;

/** The status line being shown, if any (`startStatus`), so a failure or a question can empty its line first. */
let activeStatus = null;

/** Prints `message` on a clean line and ends the process with a failure code. */
export function fail(message) {
  activeStatus?.clear();
  console.error(message);
  process.exit(1);
}

/** Fails with a plain message unless the Docker CLI is installed and its engine is running. */
export function requireDocker() {
  const check = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8" });
  if (check.error) fail("Docker is not installed: install Docker Desktop (Windows, macOS) or Docker Engine (Linux), then run this again.");
  if (check.status !== 0) fail("Docker is installed but not running: start Docker Desktop (or the Docker service on Linux), then run this again.");
}

/** A setting from the environment, else from deployer/.env without its byte order mark, parsed by Node's own `.env` parser, which the
deployer's commands (`tsx --env-file-if-exists=.env`) also use: quotes, inline comments and `export` lines read alike. */
function setting(name) {
  if (process.env[name]) return process.env[name];
  const envFile = join(REPOSITORY_DIR, "deployer", ".env");
  if (!existsSync(envFile)) return "";
  return parseEnv(readFileSync(envFile, "utf8").replace(/^﻿/, ""))[name] ?? "";
}

export const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A Solana address in base58: 32 to 44 characters, with no 0, O, I or l. */
export const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The 64 secret-key bytes of AUTHORITY_PRIVATE_KEY: the base58 key wallets export, or a keypair file's JSON array. The repository
root has no npm dependencies, so base58 is decoded here; a failure never quotes the key. */
function secretKeyBytes(text) {
  const trimmed = text.trim();
  let bytes = null;
  if (trimmed.startsWith("[")) {
    try {
      bytes = JSON.parse(trimmed);
    } catch {
      bytes = null;
    }
  } else if ([...trimmed].every((char) => BASE58_ALPHABET.includes(char))) {
    let value = 0n;
    for (const char of trimmed) value = value * 58n + BigInt(BASE58_ALPHABET.indexOf(char));
    bytes = [];
    for (; value > 0n; value /= 256n) bytes.unshift(Number(value % 256n));
    for (let index = 0; trimmed[index] === "1"; index += 1) bytes.unshift(0);
  }
  const valid = Array.isArray(bytes) && bytes.length === 64 && bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255);
  if (!valid) fail("AUTHORITY_PRIVATE_KEY is not a Solana private key: use the base58 key your wallet exports, or a keypair file's JSON array.");
  return bytes;
}

/** SOLANA_RPC_URL, DEPLOYER_RPC_MAX_RPS (a whole number in range), UNLIQ_PROGRAM_ID and the upgrade authority's key: a keypair file
from AUTHORITY_KEYPAIR_PATH (`~` means the home folder) or the key itself from AUTHORITY_PRIVATE_KEY, exactly one of them, checked. */
export function deployerSettings() {
  const programIdSetting = setting("UNLIQ_PROGRAM_ID");
  const rpcUrl = setting("SOLANA_RPC_URL");
  const rpcMaxRpsText = setting("DEPLOYER_RPC_MAX_RPS");
  const rpcMaxRps = rpcMaxRpsText ? (/^\d+$/.test(rpcMaxRpsText.trim()) ? Number(rpcMaxRpsText) : NaN) : DEFAULT_RPC_MAX_RPS;
  if (!(rpcMaxRps >= 1 && rpcMaxRps <= RPC_MAX_RPS_LIMIT)) {
    fail(`DEPLOYER_RPC_MAX_RPS in deployer/.env must be a whole number from 1 to ${RPC_MAX_RPS_LIMIT}, not "${rpcMaxRpsText}"; leave it empty for ${DEFAULT_RPC_MAX_RPS}.`);
  }
  const keypairSetting = setting("AUTHORITY_KEYPAIR_PATH");
  const privateKey = setting("AUTHORITY_PRIVATE_KEY");
  if (!rpcUrl) fail("Set SOLANA_RPC_URL in deployer/.env to your mainnet RPC endpoint.");
  if (keypairSetting && privateKey) fail("Set either AUTHORITY_KEYPAIR_PATH or AUTHORITY_PRIVATE_KEY in deployer/.env, not both.");
  if (!keypairSetting && !privateKey) {
    fail("Set AUTHORITY_KEYPAIR_PATH (npm run save-keypair --workspace deployer creates the file) or AUTHORITY_PRIVATE_KEY in deployer/.env.");
  }
  if (privateKey) return { rpcUrl, rpcMaxRps, programIdSetting, authority: { secretKey: secretKeyBytes(privateKey) } };
  const keypairPath = resolve(keypairSetting.replace(/^~(?=$|[\\/])/, homedir()));
  if (!existsSync(keypairPath)) fail(`AUTHORITY_KEYPAIR_PATH points to ${keypairPath}, but no file exists there.`);
  return { rpcUrl, rpcMaxRps, programIdSetting, authority: { keypairPath: realpathSync.native(keypairPath) } };
}

/** The program's address: from target/deploy/unliq-keypair.json, which fixes it, or else from UNLIQ_PROGRAM_ID, so a closed or cleaned
`target/` never loses track of a deployed program. Fails when the two disagree or neither is there. */
export function programAddress(toolchain, programIdSetting) {
  if (!existsSync(PROGRAM_KEYPAIR)) {
    if (SOLANA_ADDRESS.test(programIdSetting)) return programIdSetting;
    toolchain.stop();
    fail("target/deploy/unliq-keypair.json (it fixes the program address) is missing, and UNLIQ_PROGRAM_ID is not a Solana address.");
  }
  const fromKeypair = capture(toolchain, "solana address -k target/deploy/unliq-keypair.json", "Could not read the program address.");
  if (programIdSetting && programIdSetting !== fromKeypair) {
    toolchain.stop();
    fail(`UNLIQ_PROGRAM_ID is ${programIdSetting}, but target/deploy/unliq-keypair.json is ${fromKeypair}. Fix one so they match.`);
  }
  return fromKeypair;
}

const SPINNER_FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const SPINNER_FRAME_MS = 100;

/** One status line for a long step. In a terminal it redraws itself with a spinner and the time since it started; elsewhere (a
pipe or a log file) each new stage is printed once, and its changing `detail` is left out. */
export function startStatus() {
  const live = process.stdout.isTTY === true;
  let startedAt = Date.now();
  let stage = "";
  let text = "";
  let frame = 0;
  let timer = null;
  const draw = () => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    const elapsed = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    process.stdout.write(`\r${SPINNER_FRAMES[frame++ % SPINNER_FRAMES.length]} ${text} · ${elapsed}\x1b[K`);
  };
  /** Stops redrawing and empties the line, so a prompt, a result or an error starts on a clean one. */
  const clear = () => {
    clearInterval(timer);
    timer = null;
    stage = "";
    if (live) process.stdout.write("\r\x1b[K");
  };
  activeStatus = { clear };
  return {
    clear,
    /** Shows `nextStage`, with `detail` (such as a count) after it; the clock restarts when the stage changes. */
    set(nextStage, detail = "") {
      if (nextStage !== stage) {
        stage = nextStage;
        startedAt = Date.now();
        if (!live) console.log(nextStage);
      }
      text = detail ? `${nextStage} ${detail}` : nextStage;
      if (!live) return;
      timer ??= setInterval(draw, SPINNER_FRAME_MS);
      draw();
    },
    /** Ends the line with a tick and `message`. */
    done(message) {
      clear();
      console.log(`✓ ${message}`);
    },
  };
}

/** Asks a yes/no question; anything but "y" is no, and so is Ctrl+C or input that ends without an answer, which leaves the
cursor on the question's line, so that line is ended first. */
export async function confirm(question) {
  activeStatus?.clear();
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const ended = new Promise((resolveEnded) => terminal.once("close", () => resolveEnded(null)));
  const answer = await Promise.race([terminal.question(`${question} [y/N] `), ended]);
  terminal.close();
  if (answer === null) {
    console.log();
    return false;
  }
  return answer.trim().toLowerCase() === "y";
}

/** One `--mount` value from `key=value` fields: Docker reads it as a CSV line, so a field holding a comma or a quote (a folder name
can) is quoted, its quotes doubled. */
function mountSpec(...fields) {
  return fields.map((field) => (/[",]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field)).join(",");
}

/** Removes toolchain containers whose starting process no longer runs (it was killed before its exit handler ran), since a deploy's
container may hold the authority key. A process that cannot be signalled but exists (EPERM) still counts as running; a container
recorded under this process's own pid is older than this process, whose pid was reused, so it goes too. */
function removeOrphanedContainers() {
  const listed = spawnSync("docker", ["ps", "--all", "--filter", `label=${CONTAINER_LABEL}`, "--format", `{{.ID}} {{.Label "${CONTAINER_LABEL}"}}`], { encoding: "utf8" });
  if (listed.status !== 0) return;
  const running = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === "EPERM";
    }
  };
  const orphans = listed.stdout
    .split("\n")
    .map((line) => line.trim().split(" "))
    .filter(([id, pid]) => id && Number.isInteger(Number(pid)) && Number(pid) > 0 && (Number(pid) === process.pid || !running(Number(pid))))
    .map(([id]) => id);
  if (orphans.length > 0) spawnSync("docker", ["rm", "--force", ...orphans], { stdio: "ignore" });
}

/** Starts a toolchain container that lives until `stop()` or this process ends, and runs commands in it with `run`. `writable`
mounts the repository read-write and the build caches; `authority` (from `deployerSettings`) puts the key at /keys/authority.json;
`relayMaxRps` also starts the pacing relay at RELAY_URL, forwarding to `env.SOLANA_RPC_URL`. */
export function startToolchain({ writable = false, authority, env = {}, relayMaxRps } = {}) {
  removeOrphanedContainers();
  const name = `unliq-toolchain-${process.pid}`;
  const args = ["run", "--detach", "--rm", "--init", "--platform", PLATFORM, "--name", name, "--label", `${CONTAINER_LABEL}=${process.pid}`];
  args.push("--mount", mountSpec("type=bind", `source=${REPOSITORY_DIR}`, "target=/unliq", ...(writable ? [] : ["readonly"])));
  args.push("--mount", "type=volume,source=unliq-agave,target=/root/.local/share/solana");
  if (writable) {
    args.push("--mount", "type=volume,source=unliq-cargo,target=/usr/local/cargo/registry");
    args.push("--mount", "type=volume,source=unliq-solana,target=/root/.cache/solana");
    args.push("--mount", "type=volume,source=unliq-test-target,target=/test-target");
  }
  if (authority?.keypairPath) args.push("--mount", mountSpec("type=bind", `source=${authority.keypairPath}`, `target=${KEY_FILE}`, "readonly"));
  /** A key given directly goes into memory-only storage, so it is never written to disk and is gone when the container stops. */
  if (authority?.secretKey) args.push("--mount", "type=tmpfs,target=/keys,tmpfs-mode=0700");
  /** Only each variable's name goes on the command line; Docker reads its value from this process's environment. */
  for (const key of Object.keys(env)) args.push("--env", key);
  args.push("--workdir", "/unliq", IMAGE, "sleep", "infinity");

  const started = spawnSync("docker", args, { encoding: "utf8", env: { ...process.env, ...env } });
  if (started.status !== 0) fail(`Could not start the toolchain container: ${(started.stderr || "").trim()}`);
  const relayName = `${name}-relay`;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    spawnSync("docker", ["rm", "--force", ...(relayMaxRps ? [relayName] : []), name], { stdio: "ignore" });
  };
  /** The container may hold the authority key, so it goes when this process exits, on Ctrl+C or when the terminal closes; one left
  behind by a killed process is removed by the next start (`removeOrphanedContainers`). */
  process.once("exit", stop);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.once(signal, () => {
      stop();
      process.exit(code);
    });
  }
  /** Replaces each value passed in `env` (such as an RPC URL with an API key) by its variable name in output this script prints, in
  the form given and in the normalised form a URL parser prints back (with a `/` added before the query, the host lowercased). */
  const forms = Object.entries(env).flatMap(([key, value]) => {
    if (!value) return [];
    const normalised = URL.canParse(value) ? new URL(value).href : value;
    return [...new Set([value, normalised])].map((form) => [key, form]);
  });
  const mask = (text) => forms.reduce((masked, [key, form]) => masked.replaceAll(form, `$${key}`), text);

  /** Runs bash `command` in the container. `quiet` returns its output instead of showing it; `masked` shows it after it ends, with
  `env` values masked, for a command whose errors may print the RPC URL. `stdout` alone is what figures are parsed from. */
  const run = (command, { quiet = false, masked = false } = {}) => {
    const result = spawnSync("docker", ["exec", name, "bash", "-c", `set -euo pipefail; export PATH=${AGAVE_BIN}:$PATH; ${command}`], {
      encoding: "utf8",
      stdio: quiet || masked ? "pipe" : "inherit",
    });
    const stdout = mask((result.stdout ?? "").trim());
    const output = mask([result.stdout, result.stderr].map((text) => (text ?? "").trim()).filter(Boolean).join("\n"));
    if (masked && output) console.log(output);
    return { ok: result.status === 0, output, stdout };
  };
  /** As `run` with `quiet`, without blocking this process, so a status line keeps moving while the command runs. */
  const runAsync = (command) =>
    new Promise((resolveRun) => {
      const child = spawn("docker", ["exec", name, "bash", "-c", `set -euo pipefail; export PATH=${AGAVE_BIN}:$PATH; ${command}`], { stdio: ["ignore", "pipe", "pipe"] });
      const collected = { stdout: "", stderr: "" };
      for (const stream of ["stdout", "stderr"]) child[stream].setEncoding("utf8").on("data", (chunk) => (collected[stream] += chunk));
      child.on("close", (code) => {
        const output = mask([collected.stdout, collected.stderr].map((text) => text.trim()).filter(Boolean).join("\n"));
        resolveRun({ ok: code === 0, output, stdout: mask(collected.stdout.trim()) });
      });
    });
  /** Runs bash `command` in the container with its errors merged into its output, so lines keep their order, and hands each line
  to `onLine` as it arrives; resolves with whether the command succeeded. */
  const runLines = (command, onLine) =>
    new Promise((resolveRun) => {
      const child = spawn("docker", ["exec", name, "bash", "-c", `set -euo pipefail; export PATH=${AGAVE_BIN}:$PATH; ${command} 2>&1`], { stdio: ["ignore", "pipe", "inherit"] });
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", onLine);
      child.on("close", (code) => resolveRun(code === 0));
    });
  if (authority?.secretKey) {
    /** The key reaches the container on standard input, never as an argument, so no command line or process list shows it. */
    const written = spawnSync("docker", ["exec", "-i", name, "sh", "-c", `umask 077 && cat > ${KEY_FILE}`], { input: JSON.stringify(authority.secretKey), stdio: ["pipe", "ignore", "ignore"] });
    authority.secretKey.fill(0);
    if (written.status !== 0) {
      stop();
      fail("Could not hand the authority key to the toolchain container.");
    }
  }
  if (!run(INSTALL_AGAVE).ok) {
    stop();
    fail(`Could not install Agave ${AGAVE_VERSION} in the container; check the internet connection and run this again.`);
  }
  if (relayMaxRps) {
    /** The relay shares the toolchain container's network, so it listens on that container's loopback and no host port is opened. */
    const relayArgs = ["run", "--detach", "--rm", "--init", "--name", relayName, "--network", `container:${name}`, "--label", `${CONTAINER_LABEL}=${process.pid}`];
    relayArgs.push("--mount", mountSpec("type=bind", `source=${join(REPOSITORY_DIR, "scripts", "rpc-relay.mjs")}`, "target=/relay.mjs", "readonly"));
    relayArgs.push("--env", "SOLANA_RPC_URL", "--env", `RELAY_MAX_RPS=${relayMaxRps}`, "--env", `RELAY_PORT=${RELAY_PORT}`, RELAY_IMAGE, "node", "/relay.mjs");
    const relay = spawnSync("docker", relayArgs, { encoding: "utf8", env: { ...process.env, ...env } });
    const ready = relay.status === 0 && run(`for attempt in $(seq 1 50); do curl -sf -o /dev/null ${RELAY_URL} && exit 0; sleep 0.2; done; exit 1`, { quiet: true }).ok;
    if (!ready) {
      stop();
      fail(`Could not start the RPC pacing relay: ${(relay.stderr || "it did not answer").trim()}`);
    }
  }
  return { run, runAsync, runLines, stop, keyFile: authority ? KEY_FILE : null };
}

/** Writes sent through the pacing relay since it started, as `{ sent, resent, paused }`, or null when it did not answer. */
export async function relayProgress(toolchain) {
  const answer = await toolchain.runAsync(`curl -sf --max-time 5 ${RELAY_URL}/progress`);
  try {
    return answer.ok ? JSON.parse(answer.stdout) : null;
  } catch {
    return null;
  }
}

/** Runs `command` in the container and returns its standard output, or stops the container and fails with `failure` and every line
the command printed. */
export function capture(toolchain, command, failure) {
  const result = toolchain.run(command, { quiet: true });
  if (!result.ok) {
    toolchain.stop();
    fail(`${failure}\n${result.output}`);
  }
  return result.stdout;
}

/** As `capture`, without blocking this process, so a status line keeps moving while the command runs. */
export async function captureAsync(toolchain, command, failure) {
  const result = await toolchain.runAsync(command);
  if (!result.ok) {
    toolchain.stop();
    fail(`${failure}\n${result.output}`);
  }
  return result.stdout;
}

/** Builds target/deploy/unliq.so in a writable toolchain container, or stops it and fails. */
export function buildProgram(toolchain) {
  /** Drops two cargo-build-sbf notices that do not apply here: its advice to reinstall itself through cargo (the toolchain is
  pinned), and its warning about the `rlib` crate type, which the LiteSVM tests need to link the program. */
  const built = toolchain.run("cargo build-sbf --manifest-path programs/unliq/Cargo.toml 2>&1 | grep -v -e 'was installed with the Solana CLI' -e 'has two crate types defined'");
  returnOwnership(toolchain, "/unliq/target");
  if (!built.ok) {
    toolchain.stop();
    fail("The program did not build; the compiler output above says why.");
  }
}

/** Hands build output back to the host user on Linux, where files written by the container's root user would stay root's. */
function returnOwnership(toolchain, path) {
  if (process.platform === "linux") toolchain.run(`chown -R ${process.getuid()}:${process.getgid()} ${path}`);
}
