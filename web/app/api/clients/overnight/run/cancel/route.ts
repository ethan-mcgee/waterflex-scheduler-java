import { NextRequest, NextResponse } from "next/server";
import { overnightCancelRequest, readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { cancelRun } from "@/lib/overnight";

/**
 * Cancels the active client's queued or running overnight run, and the day it is calculating at the scheduler. Days
 * already proposed stay for review. 404 when the run is not the client's; 409 with the run when it had already ended.
 */
export async function POST(request: NextRequest) {
  const parsed = await readBody(request, overnightCancelRequest);
  if (!parsed.success) return NextResponse.json({ error: "Name the overnight run to cancel by its id" }, { status: 400 });
  const clientId = (await activeClient(request)).id;
  const result = await cancelRun(clientId, parsed.data.runId);
  if (result === null) return NextResponse.json({ error: "This overnight run was not found." }, { status: 404 });
  if ("ended" in result) return NextResponse.json({ error: "This overnight run has already ended.", run: result.ended }, { status: 409 });
  return NextResponse.json({ run: result.cancelled });
}
