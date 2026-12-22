import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { deliveryRemoved } from "@/lib/customerContracts";
import { removeDelivery } from "@/lib/customerDeliveries";

/** Removes a delivery that was added in the portal. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ account: string; number: string }> }) {
  const { account, number } = await params;
  const result = await removeDelivery((await activeClient(req)).id, account, number);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(deliveryRemoved.parse(result));
}
