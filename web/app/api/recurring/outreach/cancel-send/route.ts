import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { cancelSends } from "@/lib/outreachActions";
import { cancelSendRequest, cyclesChanged } from "@/lib/outreachContracts";

/** Calls off scheduled notices that have not gone out. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, cancelSendRequest);
  if (!parsed.success) return NextResponse.json({ error: "Give your name." }, { status: 400 });
  const result = await cancelSends((await activeClient(req)).id, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(cyclesChanged.parse(result));
}
