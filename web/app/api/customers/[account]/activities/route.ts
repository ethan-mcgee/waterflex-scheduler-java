import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { NoClientTimeZone } from "@/lib/clientTimeZone";
import { readBody } from "@/lib/contracts";
import { activityCreate, recordAdded } from "@/lib/customerContracts";
import { addActivity } from "@/lib/customers";

/** Logs something that happened with a customer, and the task that follows it up when one is given. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  const parsed = await readBody(req, activityCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the activity's date and time, type, description and your name." }, { status: 400 });
  try {
    const result = await addActivity((await activeClient(req)).id, account, parsed.data, new Date());
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(recordAdded.parse(result), { status: 201 });
  } catch (error) {
    if (error instanceof NoClientTimeZone) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
