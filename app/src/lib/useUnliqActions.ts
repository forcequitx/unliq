"use client";

import {
  PERMISSION_ACTIONS,
  PERMISSION_LIFETIME_SECS,
  UNLIQ_PERMISSION_BITS,
  createUnliqTransactionPlanner,
  depositInstruction,
  grantPermissionInstructions,
  initLedgerInstruction,
  planAction,
  relendInstructions,
  setPermissionInstruction,
  setPolicyInstruction,
  setUnitInstruction,
  unliqErrorMessage,
  withdrawInstruction,
  type Policy,
  type TransactionFormat,
  type UnliqMarkets,
} from "@unliq/client";
import {
  SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED,
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
  SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN,
  address,
  fetchAddressesForLookupTables,
  isSolanaError,
  isTransactionModifyingSigner,
  type Address,
  type AddressesByLookupTableAddress,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { useConnectedWallet } from "@solana/kit-plugin-wallet/react";
import { useClient } from "@solana/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { publicConfig } from "@/lib/env";
import { accountName, errorMessage, isWalletDecline } from "@/lib/format";
import type { AppClient } from "@/lib/solanaClient";

/** A pending action waits first for the trader to sign in the wallet, then for the network to confirm the transaction. */
type ActionStatus =
  | { state: "idle" }
  | { state: "pending"; label: string; step: "wallet" | "network" }
  | { state: "done"; label: string; signature: string }
  | { state: "error"; label: string; message: string };

/** The wallet's signer, calling `onSigned` once the wallet returns the signed transaction; the same object must sign every
instruction and the fee, because Kit refuses two different signers for one address. */
function reportingSigned(signer: TransactionSigner, onSigned: () => void): TransactionSigner {
  if (!isTransactionModifyingSigner(signer)) return signer;
  return Object.freeze({
    ...signer,
    modifyAndSignTransactions: async (...args: Parameters<typeof signer.modifyAndSignTransactions>) => {
      const signed = await signer.modifyAndSignTransactions(...args);
      onSigned();
      return signed;
    },
  });
}

/** The newest format a wallet says it signs, or null when it signs neither v1 nor v0. */
export function newestTransactionVersion(versions: ReadonlySet<TransactionFormat | "legacy"> | undefined): TransactionFormat | null {
  if (versions?.has(1)) return 1;
  return versions?.has(0) ? 0 : null;
}

/** An error and its chain of causes, outermost first: Kit wraps a failed send (and the simulation that estimates its limits) around
the wallet's refusal or the transaction's own error, and the failed simulation's context carries the program logs. */
function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let link = error; link !== undefined && link !== null && chain.length < 8; link = link instanceof Error ? link.cause : undefined) chain.push(link);
  return chain;
}

/** Size of Kit's code range for an instruction that failed on chain (from `SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN`). */
const INSTRUCTION_ERROR_CODES = 1_000;

/** Whether the error proves a signed transaction changed nothing: it expired before landing, or an instruction failed and so the
whole transaction reverted. A failed send or confirmation proves neither, since the transaction may still land. */
function changedNothing(chain: unknown[]): boolean {
  return chain.some((link) => {
    if (!isSolanaError(link)) return false;
    const code = link.context.__code;
    return code === SOLANA_ERROR__BLOCK_HEIGHT_EXCEEDED || (code >= SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN && code < SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN + INSTRUCTION_ERROR_CODES);
  });
}

/** A failed action's message: a calm note when the trader declined in the wallet, the Unliq error's sentence when Unliq's program
refused, a warning to check first when a signed transaction may still land, otherwise the error with its code or text. */
function actionErrorMessage(error: unknown, signed: boolean): string {
  const chain = causeChain(error);
  if (!signed && chain.some(isWalletDecline)) return "You cancelled it in your wallet, so nothing was sent.";
  const cause = chain.at(-1);
  const text = errorMessage(cause) ?? "The wallet or the network stopped the request without giving a reason. Try again.";
  /** A code is Unliq's only when Unliq failed first, by the simulation's logs or else the error's own text; a called program's code
  (Jupiter, Phoenix, Ember), or one neither can place, means something else. */
  const logs = chain.flatMap((link) => (isSolanaError(link) && "logs" in link.context && Array.isArray(link.context.logs) ? [link.context.logs as string[]] : []))[0];
  const firstFailed = logs ? logs.flatMap((line) => line.match(/^Program (\S+) failed/)?.[1] ?? [])[0] : text.match(/Program (\S+) failed/)?.[1];
  const unliqFailed = firstFailed === publicConfig.programId;
  const customError = chain.find((link) => isSolanaError(link, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM));
  if (unliqFailed && isSolanaError(customError, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM)) {
    const unliqMessage = unliqErrorMessage(customError.context.code);
    if (unliqMessage) return unliqMessage;
  }
  const custom = text.match(/custom program error: (0x[0-9a-f]+)|"Custom":\s*(\d+)/i);
  if (custom) {
    const code = custom[1] ? parseInt(custom[1], 16) : Number(custom[2]);
    return (unliqFailed ? unliqErrorMessage(code) : undefined) ?? text;
  }
  const code = isSolanaError(cause) && text.startsWith("Solana error #") ? cause.context.__code : null;
  if (signed && !changedNothing(chain)) {
    return `The network did not confirm the transaction (${code === null ? text : `Solana error ${code}`}), so it may still have gone through. Wait for this page to refresh and check it before you try again.`;
  }
  if (code !== null) return `The transaction did not go through (Solana error ${code}). Nothing changed; try again.`;
  return text;
}

const LOOKUP_RETRY_FIRST_MS = 15_000;
const LOOKUP_RETRY_MAX_MS = 120_000;

/** Contents of Unliq's address lookup table read from the chain: empty while loading or when none is configured, and `failed`
while the last read did not succeed. A failed read is tried again after 15 s, doubling up to every 2 minutes, until it succeeds. */
function useLookupTables(client: AppClient): { tables: AddressesByLookupTableAddress; failed: boolean } {
  const [tables, setTables] = useState<AddressesByLookupTableAddress>({});
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!publicConfig.lookupTable) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    fetchAddressesForLookupTables([address(publicConfig.lookupTable)], client.rpc)
      .then((loaded) => {
        if (cancelled) return;
        setTables(loaded);
        setFailed(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setFailed(true);
        console.error(`Could not read Unliq's address lookup table: ${errorMessage(error) ?? "the RPC gave no reason"}`);
        retry = setTimeout(() => setAttempt((count) => count + 1), Math.min(LOOKUP_RETRY_MAX_MS, LOOKUP_RETRY_FIRST_MS * 2 ** attempt));
      });
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [client, attempt]);
  return { tables, failed };
}

/** Builds Unliq and Phoenix instructions for the connected wallet and sends each action as one atomic transaction in the
newest format it signs: v1, or v0 compressed through Unliq's lookup table. `onConfirmed` gets the signing wallet after each
confirmed transaction. */
export function useUnliqActions(markets: UnliqMarkets | undefined, treasuryUsdc: Address | null, ownerUsdc: Address | null, onConfirmed?: (wallet: Address) => void) {
  const client = useClient<AppClient>();
  const connected = useConnectedWallet(client);
  const { tables: lookupTables, failed: lookupTableFailed } = useLookupTables(client);
  const [status, setStatus] = useState<ActionStatus>({ state: "idle" });
  /** Set from the first await of an action until it ends, so a second click before the pending status renders sends nothing. */
  const running = useRef(false);
  const confirmed = useRef(onConfirmed);
  useEffect(() => {
    confirmed.current = onConfirmed;
  }, [onConfirmed]);
  const signer = connected?.signer as TransactionSigner | null | undefined;
  const version = newestTransactionVersion(connected?.supportedTransactionVersions);

  const run = useCallback(
    async (label: string, build: (owner: TransactionSigner, markets: UnliqMarkets) => Promise<Instruction[]>) => {
      if (running.current) return false;
      const refusal = !connected
        ? "Connect a wallet first."
        : !signer
          ? "This wallet is read-only here. Connect a wallet that can sign."
          : !markets
            ? "Phoenix market data is still loading. Try again in a moment."
            : version === null
              ? "This wallet does not sign Solana's current transaction formats. Connect another wallet."
              : version === 0 && Object.keys(lookupTables).length === 0
                ? !publicConfig.lookupTable || lookupTableFailed
                  ? "This wallet can't sign Unliq's transactions on this site right now. Connect a wallet that supports Solana's newest transactions (v1)."
                  : "Unliq's address lookup table is still loading. Try again in a moment."
                : null;
      if (refusal || !signer || !markets || version === null) {
        setStatus({ state: "error", label, message: refusal ?? "" });
        return false;
      }
      running.current = true;
      let signed = false;
      try {
        const owner = reportingSigned(signer, () => {
          signed = true;
          setStatus({ state: "pending", label, step: "network" });
        });
        const message = await planAction(createUnliqTransactionPlanner(owner, version, lookupTables), await build(owner, markets));
        setStatus({ state: "pending", label, step: "wallet" });
        const result = await client.sendTransaction(message);
        setStatus({ state: "done", label, signature: String((result as { context?: { signature?: string } }).context?.signature ?? "") });
        confirmed.current?.(signer.address);
        return true;
      } catch (error) {
        setStatus({ state: "error", label, message: actionErrorMessage(error, signed) });
        return false;
      } finally {
        running.current = false;
      }
    },
    [client, connected, signer, markets, version, lookupTables, lookupTableFailed],
  );

  const requireAccounts = () => {
    if (!treasuryUsdc || !ownerUsdc) throw new Error("Unliq is not configured on this network yet.");
    return { treasuryUsdc, ownerUsdc };
  };

  return {
    status,
    canSign: Boolean(signer),
    /** Phoenix permission for the guard, the ledger and the first deposit into the reserve, in one transaction. */
    attach: (amount: bigint, escrow: bigint) =>
      run("Attach Unliq", async (owner, m) => {
        const expiresAt = BigInt(Math.floor(Date.now() / 1000) + PERMISSION_LIFETIME_SECS);
        const accounts = requireAccounts();
        return [
          ...(await grantPermissionInstructions(m, owner, expiresAt, BigInt(PERMISSION_ACTIONS))),
          await initLedgerInstruction(m, owner),
          await depositInstruction(m, { owner, ...accounts, amount, escrow }),
        ];
      }),
    deposit: (amount: bigint, escrow: bigint) => run("Deposit", async (owner, m) => [await depositInstruction(m, { owner, ...requireAccounts(), amount, escrow })]),
    /** Moves money from the Phoenix cross account back into the reserve; refused if Phoenix only queues the withdrawal. */
    relend: (amount: bigint) => run("Re-lend", async (owner, m) => relendInstructions(m, { owner, amount })),
    withdraw: (amount: bigint, escrow: bigint) => run("Withdraw", async (owner, m) => [await withdrawInstruction(m, { owner, ...requireAccounts(), amount, escrow })]),
    protect: (subaccount: number, cap: bigint, pin: bigint) =>
      run(`Protect ${accountName(subaccount).toLowerCase()}`, async (owner, m) => [await setUnitInstruction(m, { owner, subaccount, cap, pin })]),
    setPolicy: (policy: Policy) => run("Update policy", async (owner, m) => [await setPolicyInstruction(m, owner, policy)]),
    renewPermission: () =>
      run("Renew permission", async (owner, m) => [
        await setPermissionInstruction(m, owner, UNLIQ_PERMISSION_BITS, BigInt(Math.floor(Date.now() / 1000) + PERMISSION_LIFETIME_SECS), BigInt(PERMISSION_ACTIONS)),
      ]),
    revokePermission: () => run("Revoke permission", async (owner, m) => [await setPermissionInstruction(m, owner, 0n, BigInt(Math.floor(Date.now() / 1000)), null)]),
  };
}
