import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody, workOrderSaved } from "@/lib/contracts";
import { ticketBalance } from "@/lib/customerContracts";
import { setTicketBalance } from "@/lib/customers";

/** Whether the work order's ticket shows what the customer owes. Its other details are edited at /api/work-orders. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ account: string; jobId: string }> }) {
  const { account, jobId } = await params;
  const parsed = await readBody(req, ticketBalance);
  if (!parsed.success) return NextResponse.json({ error: "Say whether the ticket shows the balance." }, { status: 400 });
  const result = await setTicketBalance((await activeClient(req)).id, account, jobId, parsed.data.showBalance);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(workOrderSaved.parse(result));
}
