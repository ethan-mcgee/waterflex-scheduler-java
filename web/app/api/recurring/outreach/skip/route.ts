import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { skipCycles } from "@/lib/outreachActions";
import { skipRequest, cyclesChanged } from "@/lib/outreachContracts";

/** Skips due visits, or ends their recurring plans. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, skipRequest);
  if (!parsed.success) return NextResponse.json({ error: "Choose a reason and give your name." }, { status: 400 });
  const result = await skipCycles((await activeClient(req)).id, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(cyclesChanged.parse(result));
}
