import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { resultCodeChange, resultCodeSaved } from "@/lib/reviewContracts";

/**
 * Changes the label of one of the active client's result codes, or retires or restores it. A retired code is no longer
 * offered for a review; work orders that have it keep it.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const parsed = await readBody(req, resultCodeChange);
  if (!parsed.success) return NextResponse.json({ error: "Give the label." }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  const updated = await prisma.resultCode.updateMany({ where: { clientId, code }, data: parsed.data });
  if (updated.count === 0) return NextResponse.json({ error: `There is no result code ${code}.` }, { status: 404 });
  return NextResponse.json(resultCodeSaved.parse({ code }));
}
