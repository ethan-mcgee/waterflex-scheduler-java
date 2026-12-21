import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { taskDone, taskFinished } from "@/lib/customerContracts";
import { finishTask } from "@/lib/customers";

/** Marks a customer's task done; a repeating one makes the next. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ account: string; id: string }> }) {
  const { account, id } = await params;
  const parsed = await readBody(req, taskDone);
  if (!parsed.success) return NextResponse.json({ error: "Enter your name." }, { status: 400 });
  const result = await finishTask((await activeClient(req)).id, account, id, parsed.data.completedBy);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(taskFinished.parse(result));
}
