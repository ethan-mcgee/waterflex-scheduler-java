import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { findCustomer } from "@/lib/accountLookup";
import { date } from "@/lib/contracts";
import { customerDay } from "@/lib/customerContracts";
import { loadCustomerDay } from "@/app/customers/customerDay";

/** One day of the schedule nearest the customer, to look at while a work order is taken in for them. Reads only. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ account: string }> }) {
  const asked = date.safeParse(req.nextUrl.searchParams.get("date"));
  if (!asked.success) return NextResponse.json({ error: "Name a day, such as 2026-01-31." }, { status: 400 });
  const client = await activeClient(req);
  const customer = await findCustomer(client.id, (await params).account);
  if (customer === null) return NextResponse.json({ error: "There is no such account for this dealership." }, { status: 404 });
  const day = await loadCustomerDay(client.id, customer.location, asked.data);
  if (day === null) return NextResponse.json({ error: "This dealership has no branch yet, so it has no schedule." }, { status: 409 });
  return NextResponse.json(customerDay.parse(day));
}
