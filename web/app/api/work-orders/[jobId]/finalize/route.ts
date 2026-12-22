import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { reviewFinalize, reviewFinalized } from "@/lib/reviewContracts";
import { finalizeReview } from "@/lib/workOrderReviews";

/** Saves the review and completes its work order, in one step. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const parsed = await readBody(req, reviewFinalize);
  if (!parsed.success) return NextResponse.json({ error: "Check the review's fields and your name, then try again." }, { status: 400 });
  const client = await activeClient(req);
  const result = await finalizeReview(client.id, jobId, parsed.data, new Date());
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(reviewFinalized.parse(result));
}
