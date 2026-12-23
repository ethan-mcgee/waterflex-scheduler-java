import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { ChangeRefused } from "@/lib/apiMasterDataCore";
import { lunchRuleInput, lunchRuleVersionInput } from "@/lib/lunchBreak";
import { startLunchCheck } from "@/lib/lunchRuleChange";

/** `seen` is the rule today and the changes to come as the page showed them; the check is refused if they changed since. */
const seen = z.array(lunchRuleVersionInput).optional();
const checkLunchRuleRequest = z.discriminatedUnion("change", [
  z.object({ change: z.literal("RULE"), rule: lunchRuleInput, seen }).strict(),
  z.object({ change: z.literal("CANCEL"), seen }).strict(),
]);

/**
 * Checks a lunch rule change, or cancelling the last one still to come, against every booked day it moves. It answers one
 * JSON object a line (lib/lunchCheck.ts) as each day is known, so the page can show the check as it runs, and stops when
 * the page closes the request. Reads only: nothing is saved.
 */
export async function POST(request: NextRequest) {
  const parsed = await readBody(request, checkLunchRuleRequest);
  if (!parsed.success) return NextResponse.json({ error: "Invalid lunch rule" }, { status: 400 });
  const client = await activeClient(request), body = parsed.data, stopped = new AbortController();
  request.signal.addEventListener("abort", () => stopped.abort(), { once: true });
  let lines;
  try { lines = await startLunchCheck(client.id, body.change === "RULE" ? { kind: "RULE", rule: body.rule } : { kind: "CANCEL" }, body.seen, stopped.signal); }
  catch (error) {
    if (error instanceof ChangeRefused) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await lines.next();
        if (stopped.signal.aborted) return;
        if (next.done === true) controller.close();
        else controller.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
      } catch (error) {
        // The page reads a check without its last line as one that did not finish.
        console.error("Lunch check failed", error);
        controller.error(error);
      }
    },
    cancel() { stopped.abort(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    // A proxy in front of the portal must pass each day on at once, not hold it in a buffer.
    "X-Accel-Buffering": "no",
  } });
}
