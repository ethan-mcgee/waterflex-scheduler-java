import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { deliveryAdded, deliveryCreate } from "@/lib/customerContracts";
import { addDelivery } from "@/lib/customerDeliveries";

/** Adds a delivery for a customer, kept in the portal only. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  const parsed = await readBody(req, deliveryCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the delivery a date, and each item a product, a quantity and a unit price." }, { status: 400 });
  const result = await addDelivery((await activeClient(req)).id, account, parsed.data, new Date());
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(deliveryAdded.parse(result), { status: 201 });
}
