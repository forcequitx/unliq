/** Copies the deployment's settings from deployer/.env, the main settings file, into the keeper's, alert bot's and app's env files:
the program ID, the lookup table and the RPC URL, each under the name that workspace reads. It prints which settings it set, never
their values. Usage: npm run sync-env */

import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { REPOSITORY_DIR, SOLANA_ADDRESS } from "./solana-toolchain.mjs";

const DEPLOYER_ENV = join(REPOSITORY_DIR, "deployer", ".env");

/** Where each deployer setting goes: the workspace, and the name it reads the setting under. The app's browser RPC
(NEXT_PUBLIC_SOLANA_RPC_URL) is never written, because it must be a separate, browser-safe key. */
const TARGETS = {
  SOLANA_RPC_URL: [
    ["keeper", "SOLANA_RPC_URL"],
    ["alerts", "SOLANA_RPC_URL"],
    ["app", "SOLANA_RPC_URL"],
  ],
  UNLIQ_PROGRAM_ID: [
    ["keeper", "UNLIQ_PROGRAM_ID"],
    ["alerts", "UNLIQ_PROGRAM_ID"],
    ["app", "NEXT_PUBLIC_UNLIQ_PROGRAM_ID"],
  ],
  UNLIQ_LOOKUP_TABLE: [["app", "NEXT_PUBLIC_UNLIQ_LOOKUP_TABLE"]],
};

/** Settings a deployer command may write into deployer/.env before the copy. */
const WRITABLE_SETTINGS = ["UNLIQ_PROGRAM_ID", "UNLIQ_LOOKUP_TABLE"];

const settingLine = (key) => new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);

/** The text after `KEY=` on the last line that sets `key`, quotes and all, so it is copied exactly as written; null when unset. */
function rawValue(text, key) {
  const line = text.split(/\r?\n/).filter((candidate) => settingLine(key).test(candidate)).pop();
  return line === undefined ? null : line.slice(line.indexOf("=") + 1).trim();
}

/** True when a raw value holds nothing: empty, only empty quotes, or only a comment (an unquoted `#` starts one). */
const isEmpty = (raw) => raw === null || raw.startsWith("#") || raw.replace(/^(["'])(.*)\1$/, "$2").trim() === "";

/** Sets `key` to `raw` on every line that sets it, keeping an `export` in front, or adds a line; every other line and the file's
line endings stay as they were. */
function setSetting(text, key, raw) {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.split(/\r?\n/);
  let found = false;
  const updated = lines.map((line) => {
    if (!settingLine(key).test(line)) return line;
    found = true;
    return `${/^\s*export\s/.test(line) ? "export " : ""}${key}=${raw}`;
  });
  if (!found) {
    if (updated.at(-1) === "") updated.splice(-1, 0, `${key}=${raw}`);
    else updated.push(`${key}=${raw}`, "");
  }
  return updated.join(newline);
}

/** The env file this command writes for a workspace: for the app, .env.local when it exists (Next.js reads it before .env), else
.env. A missing file is started from the workspace's .env.example. */
function envFile(workspace) {
  const dir = join(REPOSITORY_DIR, workspace);
  const names = workspace === "app" ? [".env.local", ".env"] : [".env"];
  const existing = names.map((name) => join(dir, name)).find((path) => existsSync(path));
  if (existing) return { path: existing, text: readFileSync(existing, "utf8"), created: false };
  return { path: join(dir, names[0]), text: readFileSync(join(dir, ".env.example"), "utf8"), created: true };
}

/** Writes an env file through a temporary file beside it, flushed to disk and then renamed over it, so a write that stops part-way
leaves the file as it was. An existing file keeps its permissions; a new one is readable by its owner only. */
function writeEnvFile(path, text) {
  const temporary = `${path}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: existsSync(path) ? statSync(path).mode & 0o777 : 0o600, flush: true });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Writes `values` (raw text by setting name) into deployer/.env, then copies the deployment's settings from it into every other
env file that reads them. Returns one line per file for the caller to print. */
export function syncEnv(values = {}) {
  if (!existsSync(DEPLOYER_ENV)) throw new Error("deployer/.env is missing; copy deployer/.env.example to it and fill it in first.");
  let deployer = readFileSync(DEPLOYER_ENV, "utf8");
  const report = [];
  const written = Object.entries(values).filter(([key, raw]) => rawValue(deployer, key) !== raw);
  for (const [key, raw] of written) deployer = setSetting(deployer, key, raw);
  if (written.length > 0) {
    writeEnvFile(DEPLOYER_ENV, deployer);
    report.push(`deployer/.env: set ${written.map(([key]) => key).join(", ")}`);
  }

  /** The settings each workspace receives, as [its name for the setting, raw value]. */
  const byWorkspace = new Map();
  for (const [source, targets] of Object.entries(TARGETS)) {
    const raw = rawValue(deployer, source);
    if (isEmpty(raw)) {
      report.push(`${source} is empty in deployer/.env, so the other files keep theirs.`);
      continue;
    }
    for (const [workspace, key] of targets) byWorkspace.set(workspace, [...(byWorkspace.get(workspace) ?? []), [key, raw]]);
  }

  for (const [workspace, settings] of byWorkspace) {
    const file = envFile(workspace);
    const changed = settings.filter(([key, raw]) => rawValue(file.text, key) !== raw);
    const name = relative(REPOSITORY_DIR, file.path).replaceAll("\\", "/");
    if (changed.length === 0) {
      report.push(`${name}: already up to date`);
      continue;
    }
    const text = changed.reduce((current, [key, raw]) => setSetting(current, key, raw), file.text);
    writeEnvFile(file.path, text);
    report.push(`${name}: ${file.created ? "created from .env.example, " : ""}set ${changed.map(([key]) => key).join(", ")}`);
    if (workspace === "app") report.push("Restart the app (npm run dev --workspace app) so it reads the new settings.");
  }
  if (byWorkspace.has("app")) report.push(...appOverrides(byWorkspace.get("app"), basename(envFile("app").path)));
  return report;
}

/** Next.js's env files for each mode, first one to set a key wins (`@next/env`). */
const APP_ENV_ORDER = ["development", "production"].map((mode) => [`.env.${mode}.local`, ".env.local", `.env.${mode}`, ".env"]);

/** A warning for each app setting this command wrote to `writtenName` that a file Next.js reads first also sets, with a different value. */
function appOverrides(settings, writtenName) {
  const earlier = new Set(APP_ENV_ORDER.flatMap((order) => order.slice(0, order.indexOf(writtenName))));
  const warnings = [];
  for (const fileName of earlier) {
    const path = join(REPOSITORY_DIR, "app", fileName);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    const overridden = settings.filter(([key, raw]) => !isEmpty(rawValue(text, key)) && rawValue(text, key) !== raw).map(([key]) => key);
    if (overridden.length > 0) warnings.push(`app/${fileName} also sets ${overridden.join(", ")}, and Next.js uses that value instead; update or remove it there.`);
  }
  return warnings;
}

/** Run as a command: optional KEY=address arguments (only WRITABLE_SETTINGS) are written to deployer/.env first. */
if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const values = {};
  for (const argument of process.argv.slice(2)) {
    const [key, ...rest] = argument.split("=");
    if (!WRITABLE_SETTINGS.includes(key) || !SOLANA_ADDRESS.test(rest.join("="))) {
      console.error(`"${argument}" is not accepted; only ${WRITABLE_SETTINGS.map((name) => `${name}=<address>`).join(" or ")}, with a Solana address, can be passed.`);
      process.exit(1);
    }
    values[key] = rest.join("=");
  }
  try {
    for (const line of syncEnv(values)) console.log(line);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
