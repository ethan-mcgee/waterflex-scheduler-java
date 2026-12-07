import { z } from "zod";
import { readBody, text } from "@/lib/contracts";
import { NextRequest, NextResponse } from "next/server";
import { removeApiTimeOff } from "@/lib/apiTimeOff";
import { apiTimeOffStep } from "@/lib/apiTimeOffRoute";
import { activeClient } from "@/lib/activeClient";
import { notFound, ownsTimeOffRequest } from "@/lib/clientScope";

/** Removes approved time off that has not ended; the request is kept as REMOVED. */
export async function POST(request: NextRequest) {
  const parsed = await readBody(request, z.object({ id: text }).strict());
  if (!parsed.success) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  const clientId = (await activeClient(request)).id;
  if (!(await ownsTimeOffRequest(clientId, parsed.data.id))) return notFound("Time-off request");
  return apiTimeOffStep(async () => removeApiTimeOff(clientId, parsed.data.id));
}
