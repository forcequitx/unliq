/** Solana RPC with a per-request timeout and bounded retries on rate limits, server errors, timeouts and network failures. */

import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, createDefaultRpcTransport, createSolanaRpcFromTransport, isSolanaError, type RpcTransport } from "@solana/kit";

type RetryOptions = { attempts: number; baseDelayMs: number; maxDelayMs: number; timeoutMs: number };

const DEFAULT_RETRY: RetryOptions = { attempts: 4, baseDelayMs: 500, maxDelayMs: 10_000, timeoutMs: 20_000 };

/** Milliseconds to wait before retrying `error`, or null when retrying cannot help (a client error such as a bad request). The
backoff doubles per attempt with ±25% jitter, so clients rate-limited together do not retry in step (Helius's guidance). */
function retryDelay(error: unknown, attempt: number, options: RetryOptions): number | null {
  const backoff = Math.min(options.baseDelayMs * 2 ** (attempt - 1), options.maxDelayMs) * (0.75 + Math.random() * 0.5);
  if (isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    const status = error.context.statusCode;
    if (status !== 429 && status < 500) return null;
    const retryAfterSecs = Number(error.context.headers.get("retry-after"));
    return Number.isFinite(retryAfterSecs) && retryAfterSecs > 0 ? Math.min(retryAfterSecs * 1000, options.maxDelayMs) : backoff;
  }
  const name = (error as { name?: string } | null)?.name;
  return error instanceof TypeError || name === "TimeoutError" ? backoff : null;
}

/** Wraps a transport so each attempt times out and transient failures are retried with exponential backoff. A request the
caller aborted is never retried. Re-sending a signed transaction is safe: the network deduplicates it by signature. */
export function retryingTransport(inner: RpcTransport, options: RetryOptions = DEFAULT_RETRY): RpcTransport {
  return async <TResponse>(config: Parameters<RpcTransport>[0]) => {
    for (let attempt = 1; ; attempt += 1) {
      const timeout = AbortSignal.timeout(options.timeoutMs);
      const signal = config.signal ? AbortSignal.any([config.signal, timeout]) : timeout;
      try {
        return await inner<TResponse>({ ...config, signal });
      } catch (error) {
        const delay = config.signal?.aborted || attempt >= options.attempts ? null : retryDelay(error, attempt, options);
        if (delay === null) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  };
}

/** Starts requests at least `minIntervalMs` apart (in call order), so one process stays under an RPC plan's per-second limit. */
function pacedTransport(inner: RpcTransport, minIntervalMs: number): RpcTransport {
  /** When the most recent request actually started; each request waits on it, so late timers never bunch requests up. */
  let lastStart: Promise<number> = Promise.resolve(0);
  return async <TResponse>(config: Parameters<RpcTransport>[0]) => {
    const start = lastStart.then(async (previous) => {
      const wait = previous + minIntervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      return Date.now();
    });
    lastStart = start;
    await start;
    return inner<TResponse>(config);
  };
}

/** The RPC client every server-side Unliq process uses. `minIntervalMs` paces requests: each waits its turn once, then its timeout
and retries start, so time in the queue never counts against the timeout. The keeper leaves it unset so rescues are never delayed;
the app server and the alert bot set it to stay under the RPC plan's rate limit. */
export function createUnliqRpc(url: string, options: { retry?: RetryOptions; minIntervalMs?: number } = {}) {
  const transport = retryingTransport(createDefaultRpcTransport({ url }), options.retry);
  return createSolanaRpcFromTransport(options.minIntervalMs ? pacedTransport(transport, options.minIntervalMs) : transport);
}

export type UnliqRpc = ReturnType<typeof createUnliqRpc>;
