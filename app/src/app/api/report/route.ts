import { SECS_PER_DAY, weeklyReport } from "@unliq/client";
import { isAddress } from "@solana/kit";

import { stringifyJson } from "@/lib/bigintJson";
import type { ReportResponse } from "@/lib/types";
import { invalidOwner, noReserve, readFailure } from "@/server/errors";
import { readHistory } from "@/server/state";

export const dynamic = "force-dynamic";

/** What Unliq did for one wallet over the last 7 days, summed from the program's own events. */
export async function GET(request: Request): Promise<Response> {
  const owner = new URL(request.url).searchParams.get("owner") ?? "";
  if (!isAddress(owner)) {
    return invalidOwner();
  }
  try {
    const nowSecs = Math.floor(Date.now() / 1000);
    const history = await readHistory(owner, nowSecs - 7 * SECS_PER_DAY);
    if (!history) {
      return noReserve();
    }
    const body: ReportResponse = { report: weeklyReport(history.records, nowSecs), complete: history.complete };
    return new Response(stringifyJson(body), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (error) {
    return readFailure(`Weekly report for ${owner}`, error);
  }
}
