import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { keepFeedback } from "@/lib/feedback";
import { feedbackKept, feedbackSend } from "@/lib/feedbackContracts";

/** Keeps feedback sent from the Help Center with the client it was sent from. Nobody is emailed. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, feedbackSend);
  if (!parsed.success) return NextResponse.json({ error: "Give your name and your feedback, and a valid email address if you add one." }, { status: 400 });
  return NextResponse.json(feedbackKept.parse(await keepFeedback((await activeClient(req)).id, parsed.data)), { status: 201 });
}
