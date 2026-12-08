import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { ChangeRefused } from "@/lib/apiMasterDataCore";
import { lunchRuleInput } from "@/lib/lunchBreak";
import { LunchRuleRefused, lunchRuleState, saveLunchRule } from "@/lib/lunchRuleChange";

/** SCHEDULED starts the rule the day after the booking horizon; NOW starts it as soon as the schedule allows. */
const saveLunchRuleRequest = z.object({ rule: lunchRuleInput, when: z.enum(["SCHEDULED", "NOW"]) }).strict();

async function answer(step: () => Promise<unknown>): Promise<NextResponse> {
  try {
    return NextResponse.json(await step());
  } catch (error) {
    if (error instanceof LunchRuleRefused) return NextResponse.json({ error: error.message, affected: error.affected }, { status: error.status });
    if (error instanceof ChangeRefused) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

/** The active client's lunch rule today, any change still to come, and the dates a change would start on. */
export async function GET(request: NextRequest) {
  const client = await activeClient(request);
  return answer(() => lunchRuleState(client.id));
}

/** Saves a lunch rule change, replacing any pending one; refused with the booked technician-days it would break. */
export async function PUT(request: NextRequest) {
  const parsed = await readBody(request, saveLunchRuleRequest);
  if (!parsed.success) return NextResponse.json({ error: "Invalid lunch rule" }, { status: 400 });
  const client = await activeClient(request);
  return answer(() => saveLunchRule(client.id, parsed.data.rule, parsed.data.when));
}

/** Cancels the pending lunch rule change; refused if a day booked under it would not hold under the rule it reverts to. */
export async function DELETE(request: NextRequest) {
  const client = await activeClient(request);
  return answer(() => saveLunchRule(client.id, null, "SCHEDULED"));
}
