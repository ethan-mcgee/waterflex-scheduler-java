import { NextResponse, type NextRequest } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { findCustomer } from "@/lib/accountLookup";
import { customerTransactions } from "@/lib/customerData";
import { csvText, dayOf, historyFilter } from "@/lib/customerDataCore";

/** The customer's history as a CSV, narrowed as the page is. Everything that matches is in it, however long. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ account: string }> }) {
  const client = await activeClient(req);
  const customer = await findCustomer(client.id, (await params).account);
  if (customer === null) return NextResponse.json({ error: "This dealership has no such account." }, { status: 404 });
  const rows = await customerTransactions(client.id, customer.id, historyFilter(name => req.nextUrl.searchParams.get(name) ?? undefined));
  const text = csvText([["Date", "Invoice", "Billed", "Description", "Reference", "Quantity", "Returned", "Unit Price", "Tax", "Total", "Statement Date"],
    ...rows.map(row => [dayOf(row.transactionDate), row.invoiceNumber, row.billed === null ? null : row.billed ? "Yes" : "No", row.description, row.reference, row.quantity?.toFixed(2) ?? null, row.returned?.toFixed(2) ?? null,
      row.unitPrice?.toFixed(4) ?? null, row.tax?.toFixed(2) ?? null, row.total.toFixed(2), row.statementDate === null ? null : dayOf(row.statementDate)])]);
  const name = `transactions-${customer.accountNumber.replace(/[^A-Za-z0-9-]+/g, "_")}.csv`;
  return new NextResponse(text, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
}
