import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { categorySaved, categoryShift, readBody } from "@/lib/contracts";
import { shiftCategory } from "@/lib/reasonCodeActions";
import { settingsAnswer } from "@/lib/reasonCodeRoute";

/** Moves one of the active client's reason code categories one place up or down. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = await readBody(req, categoryShift);
  if (!parsed.success) return NextResponse.json({ error: "Say whether the category moves up or down." }, { status: 400 });
  const { id } = await params, clientId = (await activeClient(req)).id;
  return settingsAnswer(() => shiftCategory(clientId, id, parsed.data.by), categorySaved);
}
