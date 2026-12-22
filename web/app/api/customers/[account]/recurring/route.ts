import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { seriesSave, seriesSaved } from "@/lib/recurringContracts";
import { saveSeries } from "@/lib/recurringSeries";

/** Adds a recurring work order for a customer. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  const parsed = await readBody(req, seriesSave);
  if (!parsed.success) return NextResponse.json({ error: "Give the first visit's date, how often it repeats, a work order type and a reason code." }, { status: 400 });
  const result = await saveSeries((await activeClient(req)).id, account, null, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(seriesSaved.parse(result), { status: 201 });
}
