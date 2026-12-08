/** Deployer command: saves a wallet's exported private key (base58 text, as Phantom, Solflare and Backpack export it, or a JSON
byte array) as a Solana CLI keypair file outside the repository, for AUTHORITY_KEYPAIR_PATH or KEEPER_KEYPAIR_PATH. The key
is read without echo, never printed, and only written to that file. Usage: npm run save-keypair --workspace deployer [-- <path>] */

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { createKeyPairSignerFromBytes } from "@solana/kit";
import { secretKeyBytes } from "@unliq/client/node";

const REPOSITORY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_PATH = join(homedir(), ".config", "solana", "unliq-authority.json");

/** Reads one line typed or pasted into the terminal without showing it. */
function readHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error("This command needs an interactive terminal: run it in PowerShell, Command Prompt, Terminal or the VS Code terminal (in Git Bash's own window, start it with winpty).");
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  process.stdin.resume();
  return new Promise((resolveLine, reject) => {
    let line = "";
    const finish = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish();
          resolveLine(line);
          return;
        }
        if (char === "\u0003") {
          finish();
          reject(new Error("Cancelled; no file was written."));
          return;
        }
        line = char === "\u007f" || char === "\b" ? line.slice(0, -1) : line + char;
      }
    };
    process.stdin.on("data", onData);
  });
}

async function main() {
  /** npm runs workspace scripts in the workspace folder; INIT_CWD is the folder the command was typed in. */
  const path = resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[2] ?? DEFAULT_PATH);
  const fromRepository = relative(REPOSITORY_DIR, path);
  if (fromRepository.split(sep)[0] !== ".." && !isAbsolute(fromRepository)) throw new Error(`Choose a path outside the repository (${REPOSITORY_DIR}).`);
  if (existsSync(path)) throw new Error(`${path} already exists; choose another path or move that file first.`);

  const bytes = secretKeyBytes(await readHidden("Paste the private key (it stays hidden), then press Enter: "));
  const signer = await createKeyPairSignerFromBytes(bytes).catch(() => {
    throw new Error("That key's two halves do not match; export the private key from your wallet again.");
  });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(Array.from(bytes)), { mode: 0o600, flag: "wx" });
  bytes.fill(0);
  console.log(`Saved the keypair of wallet ${signer.address} to ${path}`);
  const envPath = path.replaceAll("\\", "/");
  console.log(`For the deploy wallet, set AUTHORITY_KEYPAIR_PATH=${envPath} in deployer/.env; for a keeper wallet, set KEEPER_KEYPAIR_PATH=${envPath} in keeper/.env.`);
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
