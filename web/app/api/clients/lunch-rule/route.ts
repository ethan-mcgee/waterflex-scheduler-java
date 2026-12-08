import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { ChangeRefused } from "@/lib/apiMasterDataCore";
import { lunchRuleInput } from "@/lib/lunchBreak";
import { LunchRuleRefused, lunchRuleState, saveLunchRule } from "@/lib/lunchRuleChange";

/**
 * NOW starts the rule today before the freeze, otherwise tomorrow; SOONEST starts it on the soonest date it breaks no
 * booked day, which must still be the `date` the check showed.
 */
const saveLunchRuleRequest = z.discriminatedUnion("when", [
  z.object({ rule: lunchRuleInput, when: z.literal("NOW") }).strict(),
  z.object({ rule: lunchRuleInput, when: z.literal("SOONEST"), date: z.iso.date() }).strict(),
]);

async function answer(step: () => Promise<unknown>): Promise<NextResponse> {
  try {
    return NextResponse.json(await step());
  } catch (error) {
    if (error instanceof LunchRuleRefused) return NextResponse.json({ error: error.message, affected: error.affected }, { status: error.status });
    if (error instanceof ChangeRefused) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

/** The active client's lunch rule today, any change still to come, and the date an immediate change would start on. */
export async function GET(request: NextRequest) {
  const client = await activeClient(request);
  return answer(() => lunchRuleState(client.id));
}

/**
 * Saves a lunch rule change, replacing the pending ones from its date on. Applied now, it is refused with the booked
 * technician-days it would break; from the soonest safe date, it is refused as stale when that date has moved.
 */
export async function PUT(request: NextRequest) {
  const parsed = await readBody(request, saveLunchRuleRequest);
  if (!parsed.success) return NextResponse.json({ error: "Invalid lunch rule" }, { status: 400 });
  const client = await activeClient(request);
  const body = parsed.data;
  return answer(() => saveLunchRule(client.id, body.when === "NOW" ? { kind: "NOW", rule: body.rule }
    : { kind: "SOONEST", rule: body.rule, date: body.date }));
}

/** Cancels the pending lunch rule change; refused if a day booked under it would not hold under the rule it reverts to. */
export async function DELETE(request: NextRequest) {
  const client = await activeClient(request);
  return answer(() => saveLunchRule(client.id, { kind: "CANCEL" }));
}
