import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { ChangeRefused } from "@/lib/apiMasterDataCore";
import { lunchRuleInput, lunchRuleVersionInput } from "@/lib/lunchBreak";
import { LunchRuleRefused, lunchRuleState, saveLunchRule } from "@/lib/lunchRuleChange";

/**
 * NOW starts the rule today before the freeze, otherwise tomorrow; SOONEST starts it on the soonest date it breaks no
 * booked day, which must still be the `date` the check showed. `seen` is the rule today and the changes to come as the
 * page showed them; the settings page always sends it, and the save is refused if the rule changed since.
 */
const seen = z.array(lunchRuleVersionInput).optional();
const saveLunchRuleRequest = z.discriminatedUnion("when", [
  z.object({ rule: lunchRuleInput, when: z.literal("NOW"), seen }).strict(),
  z.object({ rule: lunchRuleInput, when: z.literal("SOONEST"), date: z.iso.date(), seen }).strict(),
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
  return answer(() => saveLunchRule(client.id, body.when === "NOW" ? { kind: "NOW", rule: body.rule, seen: body.seen }
    : { kind: "SOONEST", rule: body.rule, date: body.date, seen: body.seen }));
}

/**
 * Cancels the pending lunch rule change; refused if a day booked under it would not hold under the rule it reverts to,
 * or, with `seen`, if the rule changed since the page showed it. The body is optional.
 */
const cancelLunchRuleRequest = z.object({ seen }).strict().optional();
export async function DELETE(request: NextRequest) {
  const parsed = await readBody(request, cancelLunchRuleRequest);
  if (!parsed.success) return NextResponse.json({ error: "Invalid lunch rule cancellation" }, { status: 400 });
  const client = await activeClient(request);
  return answer(() => saveLunchRule(client.id, { kind: "CANCEL", seen: parsed.data?.seen }));
}
