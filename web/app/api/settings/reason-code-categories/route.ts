import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { categoryCreate, categorySaved, readBody } from "@/lib/contracts";
import { addCategory } from "@/lib/reasonCodeActions";
import { settingsAnswer } from "@/lib/reasonCodeRoute";

/** Adds a reason code category to the active client, after its others. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, categoryCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the category a name of up to 60 characters and a color." }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  return settingsAnswer(() => addCategory(clientId, parsed.data.name, parsed.data.color), categorySaved, 201);
}
