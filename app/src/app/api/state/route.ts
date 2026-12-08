import { isAddress } from "@solana/kit";

import { stringifyJson } from "@/lib/bigintJson";
import { invalidOwner, readFailure } from "@/server/errors";
import { readState } from "@/server/state";

export const dynamic = "force-dynamic";

/** Live Unliq, Phoenix and Jupiter Lend state for one wallet; `fresh=1` (after a confirmed action) skips the shared recent read;
a wallet's fresh reads start a few seconds apart (`FRESH_GAP_MS` in `state.ts`). */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const owner = params.get("owner") ?? "";
  if (!isAddress(owner)) {
    return invalidOwner();
  }
  try {
    const state = await readState(owner, { fresh: params.get("fresh") === "1" });
    return new Response(stringifyJson(state), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (error) {
    return readFailure(`Account state read for ${owner}`, error);
  }
}
