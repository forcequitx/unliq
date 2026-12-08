import { readFailure } from "@/server/errors";
import { readMarkets } from "@/server/state";

/** Runs on every request, never prerendered: `readMarkets` keeps its own in-memory copy and reloads it in the background. */
export const dynamic = "force-dynamic";

/** Unliq's market configuration (Phoenix accounts and arenas, Jupiter Lend USDC accounts) for building transactions in the browser,
and Phoenix's perp market list. The answer is the same for every caller, so a shared cache may keep it for a minute. */
export async function GET(): Promise<Response> {
  try {
    return Response.json(await readMarkets(), { headers: { "cache-control": "public, max-age=60" } });
  } catch (error) {
    return readFailure("Market list read", error);
  }
}
