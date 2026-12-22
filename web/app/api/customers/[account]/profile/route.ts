import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { profileSave, profileSaved } from "@/lib/customerContracts";
import { saveProfile } from "@/lib/customers";

/** Saves a customer's remark, corrected phone and email, and what they opted out of. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ account: string }> }) {
  const { account } = await params;
  const parsed = await readBody(req, profileSave);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.find(issue => issue.code === "custom")?.message ?? "Check the customer's details." }, { status: 400 });
  const result = await saveProfile((await activeClient(req)).id, account, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(profileSaved.parse(result));
}
