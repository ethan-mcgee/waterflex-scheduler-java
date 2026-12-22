import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { templateSave, templateSaved } from "@/lib/recurringContracts";
import { addTemplate } from "@/lib/recurringTemplates";

/** Adds a recurring template for the active client. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, templateSave);
  if (!parsed.success) return NextResponse.json({ error: "Give the template a name, a work order type, a reason code and how often it repeats." }, { status: 400 });
  const result = await addTemplate((await activeClient(req)).id, parsed.data);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(templateSaved.parse(result), { status: 201 });
}
