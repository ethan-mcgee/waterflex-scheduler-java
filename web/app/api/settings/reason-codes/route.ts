import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody, reasonCodeCreate, reasonCodeSaved } from "@/lib/contracts";
import { addCode } from "@/lib/reasonCodeActions";
import { settingsAnswer } from "@/lib/reasonCodeRoute";

/** Adds a reason code to the active client's catalog, in one of its categories or in none. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, reasonCodeCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the code, its label, its minutes (1 to 720), its buffer and its category." }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  return settingsAnswer(() => addCode(clientId, parsed.data), reasonCodeSaved, 201);
}
