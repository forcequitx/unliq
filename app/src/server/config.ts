import "server-only";

import { address, type Address } from "@solana/kit";

function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Set ${name} in app/.env.local; app/.env.example describes every setting.`);
  }
  return value;
}

/** A request rate from the environment: a number from 1 to 1,000, or `fallback` when unset. */
function requestsPerSecond(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 1 || rate > 1_000) {
    throw new Error(`${name} must be a number of requests per second from 1 to 1000; app/.env.example explains how to choose it.`);
  }
  return rate;
}

/** Server-side settings: `SOLANA_RPC_URL` stays on the server (the browser uses its own `NEXT_PUBLIC_SOLANA_RPC_URL`). `rpcMaxRps` paces this server's RPC requests: about 80% of the RPC
plan's limit, 8 by default (Helius Free allows 10 a second). */
export function serverConfig(): { rpcUrl: string; programId: Address; rpcMaxRps: number } {
  return {
    rpcUrl: required("SOLANA_RPC_URL", process.env.SOLANA_RPC_URL),
    programId: address(required("NEXT_PUBLIC_UNLIQ_PROGRAM_ID", process.env.NEXT_PUBLIC_UNLIQ_PROGRAM_ID)),
    rpcMaxRps: requestsPerSecond("SOLANA_RPC_MAX_RPS", process.env.SOLANA_RPC_MAX_RPS, 8),
  };
}
