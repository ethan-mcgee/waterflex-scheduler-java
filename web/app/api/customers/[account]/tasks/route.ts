import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { recordAdded, taskCreate } from "@/lib/customerContracts";
import { addTask } from "@/lib/customers";

/** Adds a task for a customer. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  const parsed = await readBody(req, taskCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the task's code, due date, subject and your name." }, { status: 400 });
  const result = await addTask((await activeClient(req)).id, account, parsed.data.task, parsed.data.createdBy);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(recordAdded.parse(result), { status: 201 });
}
