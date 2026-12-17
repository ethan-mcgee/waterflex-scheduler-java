import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody, workOrderContact, workOrderDiscarded, workOrderSaved, workOrderUpdate } from "@/lib/contracts";
import { readWorkOrderContact } from "@/lib/workOrderContact";
import { updateWorkOrder } from "@/lib/workOrderUpdate";
import { discardWaitingWorkOrder } from "@/lib/workOrderDiscard";

/** Who a work order is for and where, for the edit window. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const client = await activeClient(req);
  const result = await readWorkOrderContact(client.id, jobId);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(workOrderContact.parse(result));
}

/** Edits a work order's details, and its reason codes and time allotted while it waits for the calendar. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const parsed = await readBody(req, workOrderUpdate);
  if (!parsed.success) return NextResponse.json({ error: "Invalid work order" }, { status: 400 });
  const client = await activeClient(req);
  const result = await updateWorkOrder(client.id, jobId, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(workOrderSaved.parse(result));
}

/** Discards a work order still waiting in Unassigned: it is cancelled, not deleted. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const client = await activeClient(req);
  const result = await discardWaitingWorkOrder(client.id, jobId);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(workOrderDiscarded.parse(result));
}
