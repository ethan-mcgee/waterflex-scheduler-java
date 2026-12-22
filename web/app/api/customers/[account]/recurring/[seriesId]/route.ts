import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { seriesEnded, seriesSave, seriesSaved } from "@/lib/recurringContracts";
import { endSeries, saveSeries } from "@/lib/recurringSeries";

type Params = { params: Promise<{ account: string; seriesId: string }> };

/** Changes one of a customer's recurring work orders. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const { account, seriesId } = await params;
  const parsed = await readBody(req, seriesSave);
  if (!parsed.success) return NextResponse.json({ error: "Give the first visit's date, how often it repeats, a work order type and a reason code." }, { status: 400 });
  const result = await saveSeries((await activeClient(req)).id, account, seriesId, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(seriesSaved.parse(result));
}

/** Ends one: no more visits come due. Its past visits and booked work orders stay. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const { account, seriesId } = await params;
  const result = await endSeries((await activeClient(req)).id, account, seriesId);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(seriesEnded.parse(result));
}
