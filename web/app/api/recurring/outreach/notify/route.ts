import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { notifyCustomers } from "@/lib/outreachActions";
import { notifyRequest, notifyResult } from "@/lib/outreachContracts";

/** Notifies customers that a recurring visit is due, or records the notice while sending is off. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, notifyRequest);
  if (!parsed.success) return NextResponse.json({ error: "Choose at least one customer and give your name." }, { status: 400 });
  const result = await notifyCustomers((await activeClient(req)).id, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(notifyResult.parse(result));
}
