import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readBody, reasonCodeCreate, reasonCodeSaved } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";

/** Adds a reason code to the active client's catalog. Another client may use the same code for its own work. */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, reasonCodeCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the code, its label, its minutes (1 to 720) and its buffer." }, { status: 400 });
  try {
    const created = await prisma.serviceCatalog.create({ data: { ...parsed.data, clientId: (await activeClient(req)).id } });
    return NextResponse.json(reasonCodeSaved.parse({ code: created.code }), { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return NextResponse.json({ error: `Reason code ${parsed.data.code} already exists.` }, { status: 409 });
    throw error;
  }
}
