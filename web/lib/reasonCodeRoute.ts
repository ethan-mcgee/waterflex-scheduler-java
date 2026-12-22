import { NextResponse } from "next/server";
import type { z } from "zod";
import { needsQualifying } from "./contracts";
import { VisitsNeedQualifying } from "./reasonCodeActions";
import type { Failure } from "./refusedWrite";

/** Answers a reason code settings route with what was saved, why it was refused, or the visits a move would strand. */
export async function settingsAnswer<T extends object>(work: () => Promise<T | Failure>, saved: z.ZodType<T>, status = 200): Promise<NextResponse> {
  try {
    const result = await work();
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(saved.parse(result), { status });
  } catch (error) {
    if (error instanceof VisitsNeedQualifying) return NextResponse.json(needsQualifying.parse({ error: error.message, visits: error.visits }), { status: 409 });
    throw error;
  }
}
