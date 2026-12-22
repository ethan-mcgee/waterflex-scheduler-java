import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { logCall } from "@/lib/outreachActions";
import { callRequest, cyclesChanged } from "@/lib/outreachContracts";

/** Records a call to a customer about a due visit. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, callRequest);
  if (!parsed.success) return NextResponse.json({ error: "Choose how the call went and give your name." }, { status: 400 });
  const result = await logCall((await activeClient(req)).id, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(cyclesChanged.parse(result));
}
