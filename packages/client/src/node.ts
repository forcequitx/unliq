/** Node-only helpers for the keeper bot, the deployer commands and the alert bot: log lines, startup retries, settings from their
`.env` file, and signers from keypair files or private keys. The browser app never imports this entry (`@unliq/client/node`), so
its bundle carries no file-system code. */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";

import { address, createKeyPairSignerFromBytes, getBase58Encoder, type Address, type KeyPairSigner } from "@solana/kit";

/** Longest log line kept; error text from Telegram or the RPC is cut here so one reply cannot flood the log. */
const MAX_LOG_CHARS = 500;

/** Prints one timestamped log line: line breaks become spaces and the text is cut at `MAX_LOG_CHARS`. */
export function logLine(message: string): void {
  console.log(`${new Date().toISOString()} ${message.replace(/\s*[\r\n]+\s*/g, " ").slice(0, MAX_LOG_CHARS)}`);
}

const STARTUP_RETRY_FIRST_MS = 5_000;
const STARTUP_RETRY_MAX_MS = 60_000;

/** Runs a long-running service's startup step until it succeeds, waiting 5 s, then twice as long each time up to 60 s, so a
Phoenix or RPC outage at start delays the service instead of stopping it. Settings errors are checked before, so they still stop it. */
export async function retryStartup<T>(what: string, step: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await step();
    } catch (error) {
      const delayMs = Math.min(STARTUP_RETRY_MAX_MS, STARTUP_RETRY_FIRST_MS * 2 ** attempt);
      logLine(`Could not ${what}; retrying in ${delayMs / 1000} s: ${(error as Error).message}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** The RPC endpoints, program and priority fee every command that sends transactions needs. */
export type NetworkSettings = {
  rpcUrl: string;
  wsUrl: string;
  programId: Address;
  priorityFeeLamports: bigint;
};

/** A setting that must be set; `envFile` (such as `keeper/.env`) names where the user sets it. */
export function requiredSetting(name: string, envFile: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Set ${name} in ${envFile}; ${envFile}.example describes every setting.`);
  }
  return value;
}

/** An optional whole-number setting of at least `min`; unset or blank in `envFile` means `fallback`. */
export function wholeNumberSetting(name: string, fallback: number, min: number, envFile: string): number {
  const text = process.env[name];
  if (!text) return fallback;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min) throw new Error(`${name} must be a whole number of at least ${min}, but ${envFile} sets it to "${text}".`);
  return value;
}

/** `SOLANA_RPC_URL`, the optional `SOLANA_WS_URL`, `UNLIQ_PROGRAM_ID` and the priority fee setting named `priorityFeeName`. */
export function loadNetworkSettings(envFile: string, priorityFeeName: string): NetworkSettings {
  const rpcUrl = requiredSetting("SOLANA_RPC_URL", envFile);
  return {
    rpcUrl,
    wsUrl: process.env.SOLANA_WS_URL || rpcUrl.replace(/^http/, "ws"),
    programId: address(requiredSetting("UNLIQ_PROGRAM_ID", envFile)),
    priorityFeeLamports: BigInt(wholeNumberSetting(priorityFeeName, 10_000, 0, envFile)),
  };
}

const SECRET_KEY_BYTES = 64;

/** The 64 secret-key bytes in `text`: the base58 key wallets export, or a keypair file's JSON array. Errors never quote the input.
In Solana Kit the base58 "encoder" turns base58 text into bytes. */
export function secretKeyBytes(text: string): Uint8Array {
  const trimmed = text.trim();
  try {
    const bytes = trimmed.startsWith("[") ? Uint8Array.from(JSON.parse(trimmed) as number[]) : Uint8Array.from(getBase58Encoder().encode(trimmed));
    if (bytes.length === SECRET_KEY_BYTES) return bytes;
    bytes.fill(0);
  } catch {
    /** Falls through to the generic error below. */
  }
  throw new Error("That is not a Solana private key: use the base58 key your wallet exports, or a keypair file's JSON array.");
}

/** A signer from a private key given directly (see `secretKeyBytes`); `settingName` is named in errors, the key never is. */
async function keypairSignerFromSecret(text: string, settingName: string): Promise<KeyPairSigner> {
  const bytes = secretKeyBytes(text);
  try {
    return await createKeyPairSignerFromBytes(bytes);
  } catch {
    throw new Error(`${settingName} is not a valid Solana private key: its two halves do not match.`);
  } finally {
    bytes.fill(0);
  }
}

/** Where a wallet's key comes from: a keypair file kept outside the repository, or the private key itself from a git-ignored
`.env` file; `settingName` names the setting in errors, never the key. */
export type SignerSource = { keypairPath: string } | { privateKey: string; settingName: string };

/** Reads exactly one of `pathSetting` (a keypair file) and `keySetting` (the private key), so it is never ambiguous which wallet
signs. The key is then removed from the environment, so no child process or crash report inherits it. */
export function signerSource(pathSetting: string, keySetting: string, envFile: string): SignerSource {
  const keypairPath = process.env[pathSetting];
  const privateKey = process.env[keySetting];
  delete process.env[keySetting];
  if (keypairPath && privateKey) throw new Error(`Set either ${pathSetting} or ${keySetting} in ${envFile}, not both.`);
  if (privateKey) return { privateKey, settingName: keySetting };
  if (keypairPath) return { keypairPath };
  throw new Error(`Set ${pathSetting} or ${keySetting} in ${envFile}; ${envFile}.example describes both.`);
}

/** The signer for `source`, from its keypair file or its private key. */
export function loadSigner(source: SignerSource): Promise<KeyPairSigner> {
  return "privateKey" in source ? keypairSignerFromSecret(source.privateKey, source.settingName) : loadKeypairSigner(source.keypairPath);
}

/** Reads a Solana CLI keypair file (a JSON array of 64 bytes); a leading `~` is the home folder. Errors name the file but never
quote its contents, which a parser's message would otherwise carry into the logs. */
async function loadKeypairSigner(setting: string): Promise<KeyPairSigner> {
  const path = resolve(setting.replace(/^~(?=$|[\\/])/, homedir()));
  const text = await readFile(path, "utf8");
  let bytes: Uint8Array | null = null;
  try {
    bytes = Uint8Array.from(JSON.parse(text) as number[]);
    return await createKeyPairSignerFromBytes(bytes);
  } catch {
    throw new Error(`${path} is not a Solana keypair file: it must hold a JSON array of 64 numbers, as \`solana-keygen\` writes.`);
  } finally {
    bytes?.fill(0);
  }
}
