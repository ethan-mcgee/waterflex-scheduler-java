import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { reviewSave, reviewSaved } from "@/lib/reviewContracts";
import { saveReview } from "@/lib/workOrderReviews";

/** Saves a visit's review as a draft. Refused when it was changed since it was read, or the visit is no longer outstanding. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const parsed = await readBody(req, reviewSave);
  if (!parsed.success) return NextResponse.json({ error: "Check the review's fields and try again." }, { status: 400 });
  const client = await activeClient(req);
  const result = await saveReview(client.id, jobId, parsed.data, new Date());
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(reviewSaved.parse(result));
}
