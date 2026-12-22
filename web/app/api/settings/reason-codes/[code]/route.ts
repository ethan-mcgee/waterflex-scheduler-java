import { NextRequest, NextResponse } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { readBody, reasonCodeChange, reasonCodeSaved } from "@/lib/contracts";
import { changeCode } from "@/lib/reasonCodeActions";
import { settingsAnswer } from "@/lib/reasonCodeRoute";

/**
 * Changes one of the active client's reason codes: its label, minutes and buffer, its category, or whether it is offered
 * for new work orders. A move that would leave booked visits without a qualified technician answers 409 with the visits.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const parsed = await readBody(req, reasonCodeChange);
  if (!parsed.success) return NextResponse.json({ error: "Give the label, the minutes (1 to 720) and the buffer." }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  return settingsAnswer(() => changeCode(clientId, code, parsed.data), reasonCodeSaved);
}
