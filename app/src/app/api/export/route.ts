import { eventsCsv } from "@unliq/client";
import { isAddress } from "@solana/kit";

import { invalidOwner, noReserve, readFailure } from "@/server/errors";
import { readHistory } from "@/server/state";

export const dynamic = "force-dynamic";

/** Every Unliq event of one wallet as CSV for tax records. `x-history-complete: false` means only the newest transactions fit. */
export async function GET(request: Request): Promise<Response> {
  const owner = new URL(request.url).searchParams.get("owner") ?? "";
  if (!isAddress(owner)) {
    return invalidOwner();
  }
  try {
    const history = await readHistory(owner);
    if (!history) {
      return noReserve();
    }
    return new Response(eventsCsv(history.records), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="unliq-history-${owner.slice(0, 6)}.csv"`,
        "cache-control": "no-store",
        "x-history-complete": String(history.complete),
      },
    });
  } catch (error) {
    return readFailure(`History export for ${owner}`, error);
  }
}
