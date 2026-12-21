import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { liveVersion } from "@/lib/liveVersion";

// The answer depends on the active client's cookie, so it must not be cached at build time.
export const dynamic = "force-dynamic";

/**
 * The active client's live version, moved by every committed change to any of its data, so an open page can tell
 * cheaply whether what it was drawn with is still current (see `LiveData` in app/portal/LiveChanges.tsx).
 */
export async function GET(request: NextRequest) {
  const clientId = (await activeClient(request)).id;
  return NextResponse.json({ version: await liveVersion(clientId) }, { headers: { "Cache-Control": "no-store" } });
}
