import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody, reasonCodeMove, reasonCodesMoved } from "@/lib/contracts";
import { moveCodes } from "@/lib/reasonCodeActions";
import { settingsAnswer } from "@/lib/reasonCodeRoute";

/** Puts several of the active client's reason codes in one category, or in none: all of them, or none if one cannot move. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, reasonCodeMove);
  if (!parsed.success) return NextResponse.json({ error: "Choose the reason codes and the category to move them to." }, { status: 400 });
  const { codes, categoryId, qualify } = parsed.data, clientId = (await activeClient(req)).id;
  return settingsAnswer(() => moveCodes(clientId, codes, categoryId, qualify), reasonCodesMoved);
}
