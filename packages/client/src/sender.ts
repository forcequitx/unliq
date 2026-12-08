/** Signs, simulates and sends v1 transactions with a keypair signer: the keeper bot's and the deployer commands' way to the chain. */

import {
  appendTransactionMessageInstructions,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  assertIsTransactionWithinSizeLimit,
  assertIsTransactionWithBlockhashLifetime,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";

import { base64AccountData } from "./accounts";
import { UNLIQ_ERROR_MESSAGES, unliqErrorName, type UnliqErrorName } from "./constants";
import { decodeConfig, eventsFromLogs, type UnliqEvent } from "./layouts";
import { configAddress } from "./pda";
import { simulationBlockhash } from "./risk";
import { createUnliqRpc, type UnliqRpc } from "./rpc";

/** Signs and sends one transaction of `instructions`, returning its signature. */
export type Send = (instructions: Instruction[], priorityFeeLamports: bigint) => Promise<string>;

/** The treasury USDC account recorded in Unliq's config; fails if `init_config` has not run for this program. */
export async function readTreasuryUsdc(rpc: UnliqRpc, programId: Address): Promise<Address> {
  const configAccount = await rpc.getAccountInfo(await configAddress(programId), { encoding: "base64" }).send();
  if (!configAccount.value) {
    throw new Error(`Program ${programId} has no Unliq config yet; the deployer runs npm run init-config --workspace deployer first.`);
  }
  return decodeConfig(base64AccountData(configAccount.value.data)).treasuryUsdc;
}

const COMPUTE_UNIT_LIMIT = 1_400_000;
const LOADED_ACCOUNTS_LIMIT = 64 * 1024 * 1024;

/** A successful simulation's `events`, the records Unliq would log (see `simulatedEvents`); a failed one's readable `reason`, and
`unliqError` when Unliq itself refused, which the sweep search steers by. */
type SimulationResult = { ok: true; events: UnliqEvent[] | null } | { ok: false; reason: string; unliqError: UnliqErrorName | null };

/** The line the runtime ends a transaction's log with once it passes its size limit; every later line, events included, is dropped. */
const LOG_TRUNCATED = "Log truncated";

/** Unliq's events in a simulation's `logs`, or null when the log is missing or cut off, so an event's absence proves nothing. */
export function simulatedEvents(logs: readonly string[] | null, programId: Address): UnliqEvent[] | null {
  return logs && !logs.includes(LOG_TRUNCATED) ? eventsFromLogs(logs, programId) : null;
}

/** Builds, signs and size-checks a v1 transaction; the budget lives in the message config. `forSimulation` reuses a cached
blockhash, which the simulation replaces anyway, so a sweep search's many simulations cost no blockhash request each. */
async function buildTransaction(rpc: UnliqRpc, signer: KeyPairSigner, instructions: Instruction[], priorityFeeLamports: bigint, forSimulation = false) {
  const blockhash = forSimulation ? await simulationBlockhash(rpc) : (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value;
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => setTransactionMessageConfig({ computeUnitLimit: COMPUTE_UNIT_LIMIT, loadedAccountsDataSizeLimit: LOADED_ACCOUNTS_LIMIT, priorityFeeLamports }, m),
  );
  const transaction = await signTransactionMessageWithSigners(message);
  assertIsTransactionWithBlockhashLifetime(transaction);
  assertIsTransactionWithinSizeLimit(transaction);
  return transaction;
}

/** Explains a failed simulation by the Unliq error and its sentence only when the logs show the Unliq program (`programId`) itself
returned `Custom(code)`. A code from another program, or one the logs cannot place, is reported as a number: it may mean something else. */
function describeError(err: unknown, logs: readonly string[] | null, programId: Address): { reason: string; unliqError: UnliqErrorName | null } {
  const text = JSON.stringify(err, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
  const custom = text.match(/"Custom":"?(\d+)/);
  const failedPrograms = (logs ?? []).flatMap((line) => line.match(/^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) failed/)?.[1] ?? []);
  const origin = failedPrograms[0];
  if (custom && (origin !== programId || origin !== failedPrograms.at(-1))) return { reason: `${origin ? `program ${origin}` : "a program"} returned error ${custom[1]}`, unliqError: null };
  const name = custom ? unliqErrorName(Number(custom[1])) : undefined;
  if (name) return { reason: `${name}: ${UNLIQ_ERROR_MESSAGES[name]}`, unliqError: name };
  const lastLog = logs?.filter((line) => line.includes("failed") || line.includes("Error")).at(-1);
  return { reason: lastLog ?? text, unliqError: null };
}

/** Simulates `instructions` signed by `signer`; `programId` is the Unliq program, whose own refusals are named. */
export async function simulate(rpc: UnliqRpc, signer: KeyPairSigner, instructions: Instruction[], priorityFeeLamports: bigint, programId: Address): Promise<SimulationResult> {
  const transaction = await buildTransaction(rpc, signer, instructions, priorityFeeLamports, true);
  const { value } = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(transaction), { encoding: "base64", commitment: "confirmed", replaceRecentBlockhash: true })
    .send();
  return value.err ? { ok: false, ...describeError(value.err, value.logs, programId) } : { ok: true, events: simulatedEvents(value.logs, programId) };
}

/** What `sendInBatches` needs besides the groups: the Unliq program, the batch size and fee, a label for log lines, and the logger. */
type BatchOptions = { programId: Address; batchSize: number; priorityFeeLamports: bigint; label: string; log: (message: string) => void };

/** An RPC request that failed in transit (HTTP error, network failure or timeout), as opposed to a transaction the RPC refused. */
function isTransportError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) || error instanceof TypeError || name === "TimeoutError" || name === "AbortError";
}

/** Sends groups of instructions, `batchSize` groups per transaction so they share one base fee; a batch that cannot be built or
simulated is split in half until each group is tried alone. A failed send is not resent, since it may have landed; the caller's
next run retries it. Returns how many groups landed. */
export async function sendInBatches(
  rpc: UnliqRpc,
  signer: KeyPairSigner,
  send: Send,
  groups: Instruction[][],
  options: BatchOptions,
): Promise<number> {
  let landed = 0;
  for (let start = 0; start < groups.length; start += options.batchSize) {
    landed += await sendBatch(rpc, signer, send, groups.slice(start, start + options.batchSize), options);
  }
  return landed;
}

async function sendBatch(
  rpc: UnliqRpc,
  signer: KeyPairSigner,
  send: Send,
  batch: Instruction[][],
  options: BatchOptions,
): Promise<number> {
  const instructions = batch.flat();
  const accounts = `${batch.length} ${batch.length === 1 ? "account" : "accounts"}`;
  let failure: string | null;
  try {
    const simulation = await simulate(rpc, signer, instructions, options.priorityFeeLamports, options.programId);
    failure = simulation.ok ? null : simulation.reason;
  } catch (error) {
    /** The RPC itself failing says nothing about the batch, so splitting it would only multiply the failing requests. */
    if (isTransportError(error)) {
      options.log(`Could not simulate ${options.label} for ${accounts}; the next run retries: ${(error as Error).message}`);
      return 0;
    }
    failure = (error as Error).message;
  }
  if (failure === null) {
    try {
      options.log(`Sent ${options.label} for ${accounts} in one transaction: ${await send(instructions, options.priorityFeeLamports)}`);
      return batch.length;
    } catch (error) {
      options.log(`Sending ${options.label} for ${accounts} failed; the next run retries what did not land: ${(error as Error).message}`);
      return 0;
    }
  }
  if (batch.length === 1) {
    options.log(`Skipped ${options.label} for one account: ${failure}`);
    return 0;
  }
  const half = Math.ceil(batch.length / 2);
  return (await sendBatch(rpc, signer, send, batch.slice(0, half), options)) + (await sendBatch(rpc, signer, send, batch.slice(half), options));
}

/** Longest wait for one transaction's confirmation: a blockhash expires in about 60 to 90 s, and a stalled WebSocket must not hold
the caller, or the keeper's next action for the same unit, forever. A send that timed out may still land. */
const CONFIRM_TIMEOUT_MS = 90_000;

/** An RPC client for reads and a `send` that signs, sends and waits for confirmation over the WebSocket at `wsUrl`. */
export function createSender(rpcUrl: string, wsUrl: string) {
  const rpc = createUnliqRpc(rpcUrl);
  const rpcSubscriptions = createSolanaRpcSubscriptions(wsUrl);
  const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });
  return {
    rpc,
    async send(signer: KeyPairSigner, instructions: Instruction[], priorityFeeLamports: bigint): Promise<string> {
      const transaction = await buildTransaction(rpc, signer, instructions, priorityFeeLamports);
      await sendAndConfirm(transaction, { commitment: "confirmed", abortSignal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS) });
      return getSignatureFromTransaction(transaction);
    },
  };
}
