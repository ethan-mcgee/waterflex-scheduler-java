import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { requireClientTimeZone } from "@/lib/clientTimeZone";
import { bookVisit, dueVisit } from "@/lib/outreachActions";
import { cycleQuery, visitRequest, visitStart, visitTaken } from "@/lib/outreachContracts";
import { prefersText } from "@/lib/recurringSeries";
import { workOrderFor } from "@/app/customers/orderChoices";

/** What the Book Visit window opens with for a due visit. */
export async function GET(req: NextRequest) {
  const parsed = cycleQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Name the recurring work order and its due date." }, { status: 400 });
  const clientId = (await activeClient(req)).id, due = await dueVisit(clientId, parsed.data);
  if ("error" in due) return NextResponse.json({ error: due.error }, { status: due.status });
  const { series, customer, service } = due, order = await workOrderFor(clientId, customer, await requireClientTimeZone(clientId));
  // A retired code is left to be chosen again, as a new work order cannot have it.
  const offered = series.reasonCodes.filter(code => order.services.some(item => item.code === code));
  return NextResponse.json(visitStart.parse({ order, visit: { ...parsed.data, service, prefers: prefersText(series), draft: { reasonCodes: offered.length === 0 ? [""] : offered,
    allotted: series.durationMin === null ? null : String(series.durationMin), workOrderType: series.workOrderType ?? "", purchaseOrder: series.purchaseOrder ?? "", customerRequest: series.customerRequest ?? "",
    callFirst: series.callFirst, showBalance: series.showBalance } } }));
}

/** Takes the work order in for a due visit; its times are then found and booked as for any other. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, visitRequest);
  if (!parsed.success) return NextResponse.json({ error: "Check the work order's details." }, { status: 400 });
  const result = await bookVisit((await activeClient(req)).id, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(visitTaken.parse(result), { status: 201 });
}
