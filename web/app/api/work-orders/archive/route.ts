import { NextResponse, type NextRequest } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { csvText } from "@/lib/customerDataCore";
import { archiveFilter } from "@/lib/workOrderReviewCore";
import { allArchived } from "@/lib/workOrderReviews";

/** The archive as a CSV, narrowed as the page is. Everything that matches is in it, however long. */
export async function GET(req: NextRequest) {
  const client = await activeClient(req), zone = await clientTimeZone(client.id);
  if (zone === null) return NextResponse.json({ error: "This dealership has no branch, so its time zone is unknown." }, { status: 409 });
  const orders = await allArchived(client.id, zone, archiveFilter(name => req.nextUrl.searchParams.get(name) ?? undefined));
  const codes = (list: readonly { code: string; name: string }[]) => list.length === 0 ? null : list.map(code => `${code.code} ${code.name}`).join("; ");
  const text = csvText([["Order", "Customer", "Account", "Type", "Requested", "Completed", "Technician", "Reason Codes", "Result Codes"],
    ...orders.map(order => [String(order.orderNumber), order.customer, order.accountNumber, order.workOrder.workOrderType, order.requestedOn, order.visit?.serviceDate ?? null, order.visit?.technicianName ?? null,
      codes(order.workOrder.reasonCodes), codes(order.resultCodes)])]);
  return new NextResponse(text, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="work-orders-archive.csv"', "cache-control": "no-store" } });
}
