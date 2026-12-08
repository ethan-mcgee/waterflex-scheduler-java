import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { changeStep } from "@/lib/apiChangeRoute";
import { lunchRuleInput } from "@/lib/lunchBreak";
import { checkLunchRule } from "@/lib/lunchRuleChange";

const checkLunchRuleRequest = z.object({ rule: lunchRuleInput }).strict();

/**
 * Which booked technician-days a lunch rule change would break applied now, and the soonest date it would break none.
 * Reads only: nothing is saved.
 */
export async function POST(request: NextRequest) {
  const parsed = await readBody(request, checkLunchRuleRequest);
  if (!parsed.success) return NextResponse.json({ error: "Invalid lunch rule" }, { status: 400 });
  const client = await activeClient(request);
  return changeStep(() => checkLunchRule(client.id, parsed.data.rule));
}
