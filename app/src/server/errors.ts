import "server-only";

import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, isSolanaError } from "@solana/kit";

/** A failed request's response: one plain sentence as JSON, which no browser or shared cache may keep. */
function failure(error: string, status: number, headers: Record<string, string> = {}): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store", ...headers } });
}

/** The response for a request whose `owner` is not a Solana address. */
export function invalidOwner(): Response {
  return failure("The owner in the request is not a valid Solana wallet address.", 400);
}

/** The response for a wallet that has no ledger, so no history to report or export. */
export function noReserve(): Response {
  return failure("This wallet has no Unliq reserve", 404);
}

/** Thrown when the server already runs as many chain reads as it allows; answered like a rate-limited RPC, so the page waits. */
export class ServerBusyError extends Error {
  constructor() {
    super("Too many chain reads are running; try again shortly.");
  }
}

/** Thrown when a caller's wait for a shared read ran out while the read runs on; its message is the sentence the caller is shown. */
export class ReadDeadlineError extends Error {}

/** Seconds a 503 asks the caller to wait before asking again. */
const RETRY_AFTER_SECS = "15";

/** Hides credentials before a message is logged: the configured RPC URL itself (some providers put the key in its path) and any
query-string key, token or secret (`?api-key=…`). */
const redactSecrets = (message: string) => {
  const rpcUrl = process.env.SOLANA_RPC_URL;
  const withoutUrl = rpcUrl ? message.replaceAll(rpcUrl, "[RPC URL]").replaceAll(rpcUrl.replace(/\/+$/, ""), "[RPC URL]") : message;
  return withoutUrl.replace(/([?&][\w-]*(?:key|token|secret)[\w-]*=)[^&\s"']+/gi, "$1[redacted]");
};

/** Logs that `what` failed on one line, with the cause's credentials redacted and its length bounded. */
export function logFailure(what: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`${what} failed: ${redactSecrets(message).replace(/\s+/g, " ").slice(0, 300)}`);
}

/** The response for a failed chain read: a rate-limited RPC (still 429 after the transport's retries), a full server or a read past
its caller's deadline becomes 503 with a Retry-After hint, anything else 502. Callers get a plain sentence only; `logFailure` logs the cause. */
export function readFailure(what: string, error: unknown): Response {
  logFailure(what, error);
  if (error instanceof ReadDeadlineError) return failure(error.message, 503, { "retry-after": RETRY_AFTER_SECS });
  if (error instanceof ServerBusyError || (isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) && error.context.statusCode === 429)) {
    return failure("The Solana RPC is busy right now. The page tries again on its own.", 503, { "retry-after": RETRY_AFTER_SECS });
  }
  return failure("Solana accounts could not be read right now. The page tries again on its own.", 502);
}
