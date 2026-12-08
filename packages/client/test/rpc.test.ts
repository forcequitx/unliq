import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError, type RpcTransport } from "@solana/kit";
import { describe, expect, it } from "vitest";

import { retryingTransport } from "../src";

const fast = { attempts: 3, baseDelayMs: 1, maxDelayMs: 5, timeoutMs: 1_000 };
const httpError = (statusCode: number, retryAfter?: string) =>
  new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(retryAfter ? { "retry-after": retryAfter } : {}), message: "error", statusCode });

/** A transport that fails with each of `failures` in turn, then answers. */
function flaky(failures: unknown[]) {
  const calls = { count: 0 };
  const transport = (async () => {
    calls.count += 1;
    const failure = failures[calls.count - 1];
    if (failure) throw failure;
    return { jsonrpc: "2.0", id: 1, result: "ok" };
  }) as unknown as RpcTransport;
  return { transport, calls };
}

describe("retryingTransport", () => {
  it("retries rate limits, server errors and network failures, then answers", async () => {
    const { transport, calls } = flaky([httpError(429, "0.001"), new TypeError("fetch failed")]);
    await expect(retryingTransport(transport, fast)({ payload: {} })).resolves.toEqual({ jsonrpc: "2.0", id: 1, result: "ok" });
    expect(calls.count).toBe(3);
  });

  it("gives up after the attempt limit", async () => {
    const { transport, calls } = flaky([httpError(503), httpError(503), httpError(503)]);
    await expect(retryingTransport(transport, fast)({ payload: {} })).rejects.toThrow();
    expect(calls.count).toBe(3);
  });

  it("does not retry a client error or a request the caller aborted", async () => {
    const bad = flaky([httpError(400)]);
    await expect(retryingTransport(bad.transport, fast)({ payload: {} })).rejects.toThrow();
    expect(bad.calls.count).toBe(1);
    const aborted = flaky([new TypeError("fetch failed")]);
    const controller = new AbortController();
    controller.abort();
    await expect(retryingTransport(aborted.transport, fast)({ payload: {}, signal: controller.signal })).rejects.toThrow();
    expect(aborted.calls.count).toBe(1);
  });
});
