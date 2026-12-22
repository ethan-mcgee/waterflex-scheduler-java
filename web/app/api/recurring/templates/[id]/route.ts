import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { activeClient } from "@/lib/activeClient";
import { readBody } from "@/lib/contracts";
import { templateDeleted, templateSave, templateSaved, templateStatus } from "@/lib/recurringContracts";
import { deleteTemplate, saveTemplate, setTemplateActive } from "@/lib/recurringTemplates";

type Params = { params: Promise<{ id: string }> };

/** Saves a template and the customers' series that follow it, or, given only `active`, retires or restores it. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const parsed = await readBody(req, z.union([templateStatus, templateSave]));
  if (!parsed.success) return NextResponse.json({ error: "Give the template a name, a work order type, a reason code and how often it repeats." }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  const result = await ("active" in parsed.data ? setTemplateActive(clientId, id, parsed.data.active) : saveTemplate(clientId, id, parsed.data));
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(templateSaved.parse(result));
}

/** Deletes a template that no customer's recurring work order was made from. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const result = await deleteTemplate((await activeClient(req)).id, id);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(templateDeleted.parse(result));
}
