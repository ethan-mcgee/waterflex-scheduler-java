import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readBody } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { resultCodeCreate, resultCodeSaved } from "@/lib/reviewContracts";

/** Adds a result code to the active client's list. Another client may use the same code for its own work. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, resultCodeCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the code and its label." }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  try {
    const created = await prisma.resultCode.create({ data: { ...parsed.data, clientId } });
    return NextResponse.json(resultCodeSaved.parse({ code: created.code }), { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return NextResponse.json({ error: `Result code ${parsed.data.code} already exists.` }, { status: 409 });
    throw error;
  }
}
