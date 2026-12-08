/** Paces the Solana CLI's RPC traffic during a program deploy: listens on loopback in the toolchain container's network and forwards
to SOLANA_RPC_URL at most RELAY_MAX_RPS requests a second, reads first except every third start, retrying rate limits and server
errors with backoff. Started by `startToolchain` in solana-toolchain.mjs; never logs the RPC URL. */

import { createServer } from "node:http";

const upstream = process.env.SOLANA_RPC_URL;
const maxRps = Number(process.env.RELAY_MAX_RPS);
const port = Number(process.env.RELAY_PORT);
if (!upstream || !(maxRps > 0) || !Number.isInteger(port)) {
  console.error("rpc-relay needs SOLANA_RPC_URL, RELAY_MAX_RPS and RELAY_PORT.");
  process.exit(1);
}

const REQUEST_TIMEOUT_MS = 30_000;
const ATTEMPTS = 5;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
/** Every this many starts, a queued send goes before queued reads, so steady status polling never holds the upload's writes back. */
const SEND_SLOT_EVERY = 3;
/** A send queued this long is answered with an error instead of forwarded: its blockhash has likely expired, and the CLI re-signs it. */
const SEND_MAX_QUEUED_MS = 60_000;
const UNREACHABLE = JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "The RPC could not be reached." }, id: null });
const EXPIRED = JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "The relay held this transaction too long; sign it again." }, id: null });

const intervalMs = 1000 / maxRps;
/** Reads (status checks, blockhashes) usually start before sends, so confirming what landed rarely waits behind queued upload writes. */
const reads = [];
const sends = [];
let lastStart = 0;
/** After a rate limit, no request starts before this time, so the queued ones do not meet the same limit. */
let pausedUntil = 0;
let starts = 0;
let timer = null;
/** Upload progress for the deploy script's status line: the distinct transactions the RPC accepted, and how many sends repeated one. */
const acceptedTransactions = new Set();
let repeatedSends = 0;

/** The next job to start: a send on every `SEND_SLOT_EVERY`th start, otherwise a read first. */
function nextJob() {
  starts += 1;
  const sendFirst = starts % SEND_SLOT_EVERY === 0;
  return sendFirst ? (sends.shift() ?? reads.shift()) : (reads.shift() ?? sends.shift());
}

/** Answers a queued send whose transaction has waited too long with HTTP 503: the CLI's parallel sender treats an HTTP error as
retryable and re-signs the transaction, while a JSON-RPC error answered with 200 would end the whole deploy. */
function expire(job) {
  job.res.writeHead(503, { "content-type": "application/json" });
  job.res.end(EXPIRED);
}

/** Starts the next queued request once the interval since the last start, and any rate-limit pause, has passed. */
function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    let job = nextJob();
    while (job && (job.cancelled || (job.lane === sends && Date.now() - job.queuedAt > SEND_MAX_QUEUED_MS))) {
      if (!job.cancelled) expire(job);
      job = nextJob();
    }
    if (!job) return;
    lastStart = Date.now();
    void forward(job);
    if (reads.length > 0 || sends.length > 0) schedule();
  }, Math.max(0, lastStart + intervalMs - Date.now(), pausedUntil - Date.now()));
}

/** Forwards one request; a rate limit, server error or network failure goes back to the front of its queue after a backoff that
doubles per attempt with ±25% jitter (or the server's Retry-After), and the last answer is passed on after `ATTEMPTS` tries. */
async function forward(job) {
  let response = null;
  try {
    response = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: job.body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    response = null;
  }
  const retryable = response === null || response.status === 429 || response.status >= 500;
  if (retryable && job.attempt < ATTEMPTS && !job.cancelled) {
    await response?.arrayBuffer().catch(() => undefined);
    const retryAfterSecs = Number(response?.headers.get("retry-after"));
    const backoff = Math.min(FIRST_RETRY_MS * 2 ** (job.attempt - 1), MAX_RETRY_MS) * (0.75 + Math.random() * 0.5);
    const delay = retryAfterSecs > 0 ? Math.min(retryAfterSecs * 1000, MAX_RETRY_MS) : backoff;
    if (response?.status === 429) {
      pausedUntil = Math.max(pausedUntil, Date.now() + Math.min(delay, FIRST_RETRY_MS * 2));
      clearTimeout(timer);
      timer = null;
      schedule();
    }
    job.attempt += 1;
    setTimeout(() => {
      job.lane.unshift(job);
      schedule();
    }, delay);
    return;
  }
  /** An answer whose body cannot be read counts as unreachable, so it goes back as HTTP 502 and never with the RPC's own 200. */
  const text = response ? await response.text().catch(() => null) : null;
  if (job.cancelled) return;
  if (job.lane === sends && response?.ok && text !== null && !/"error"\s*:/.test(text)) {
    const transaction = /"params"\s*:\s*\[\s*"([^"]+)"/.exec(job.body.toString())?.[1];
    if (acceptedTransactions.has(transaction)) repeatedSends += 1;
    else acceptedTransactions.add(transaction);
  }
  job.res.writeHead(text === null ? 502 : response.status, { "content-type": "application/json" });
  job.res.end(text ?? UNREACHABLE);
}

createServer((request, res) => {
  /** A GET answers locally, so the deploy script can wait for the relay and read the upload's progress without spending a request. */
  if (request.method === "GET") {
    res.end(request.url === "/progress" ? JSON.stringify({ sent: acceptedTransactions.size, resent: repeatedSends, paused: Date.now() < pausedUntil }) : "ok");
    return;
  }
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const lane = /"method"\s*:\s*"sendTransaction"/.test(body.toString()) ? sends : reads;
    const job = { body, res, lane, attempt: 1, cancelled: false, queuedAt: Date.now() };
    /** A caller that gave up is dropped from the queue, so a timed-out write is not sent late. */
    res.on("close", () => {
      if (!res.writableEnded) job.cancelled = true;
    });
    lane.push(job);
    schedule();
  });
}).listen(port, "127.0.0.1");
