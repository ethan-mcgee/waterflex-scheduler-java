import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { stopReminders } from "@/lib/outreachActions";
import { stopRequest, cyclesChanged } from "@/lib/outreachContracts";

/** Stops the reminders still to come for due visits. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, stopRequest);
  if (!parsed.success) return NextResponse.json({ error: "Give your name." }, { status: 400 });
  const result = await stopReminders((await activeClient(req)).id, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(cyclesChanged.parse(result));
}
