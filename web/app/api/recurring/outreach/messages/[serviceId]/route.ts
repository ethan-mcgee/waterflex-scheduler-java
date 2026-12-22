import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { saveMessage } from "@/lib/outreachActions";
import { messageSave, messageSaved } from "@/lib/outreachContracts";

/** Saves what a service's notices say. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ serviceId: string }> }) {
  const { serviceId } = await params;
  const parsed = await readBody(req, messageSave);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.find(issue => issue.code === "custom")?.message ?? "Write the text message, the email subject and the email." }, { status: 400 });
  const result = await saveMessage((await activeClient(req)).id, serviceId, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(messageSaved.parse(result));
}
