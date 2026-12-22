import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { contactOf, searchCustomers } from "@/lib/accountLookup";
import { customerSearchResponse } from "@/lib/customerContracts";
import { customerAddress } from "@/lib/customerSearchCore";

/** The active client's customers matching `q`, by account number, name, address, phone or invoice number. */
export async function GET(req: NextRequest) {
  const client = await activeClient(req);
  const { customers, more } = await searchCustomers(client.id, req.nextUrl.searchParams.get("q") ?? "");
  return NextResponse.json(customerSearchResponse.parse({ more, customers: customers.map(({ customer, kind, invoice }) => ({ accountNumber: customer.accountNumber,
    name: customer.name, address: customerAddress(customer), phone: contactOf(customer).phone, demo: customer.demo, kind, invoice })) }));
}
