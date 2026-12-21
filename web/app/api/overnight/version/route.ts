import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { overnightGlanceOrUnread } from "@/lib/overnightReview";

// The answer depends on the active client's cookie and the clock, so it must not be cached at build time.
export const dynamic = "force-dynamic";

/**
 * The version of the active client's overnight plans, so an open page can tell cheaply that a run started, made a day
 * or ended, a plan was decided or went out of date, or a day passed its cutoff, and reload. Stored plans that cannot be
 * read answer the unread version, as the frame was rendered with, rather than failing.
 */
export async function GET(request: NextRequest) {
  const clientId = (await activeClient(request)).id;
  const { version } = await overnightGlanceOrUnread(clientId, new Date());
  return NextResponse.json({ version }, { headers: { "Cache-Control": "no-store" } });
}
