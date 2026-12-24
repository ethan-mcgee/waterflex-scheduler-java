import { NextRequest, NextResponse } from "next/server";
import { readBody, saveOvernightSchedule } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { overnightTab, saveSchedule } from "@/lib/overnight";

// The answer depends on the active client's cookie, so it must not be cached at build time.
export const dynamic = "force-dynamic";

/** When the active client's overnight run starts, its latest run, and whether an overnight worker is there to start one. */
export async function GET(request: NextRequest) {
  return NextResponse.json(await overnightTab((await activeClient(request)).id));
}

/** Saves the active client's run time, on or off. 409 when it was saved by someone else since `expectedVersion`. */
export async function PUT(request: NextRequest) {
  const parsed = await readBody(request, saveOvernightSchedule);
  if (!parsed.success) return NextResponse.json({ error: "A run time is a 24-hour time such as 02:00, on or off" }, { status: 400 });
  const { expectedVersion, ...input } = parsed.data, result = await saveSchedule((await activeClient(request)).id, expectedVersion, input);
  if ("stale" in result) return NextResponse.json({ error: "The run time changed since it was loaded." }, { status: 409 });
  return NextResponse.json(result.saved);
}
