import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readBody, reasonCodeCreate, reasonCodeSaved } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { closeGroupQualifications } from "@/lib/reasonCodeQualifications";

/**
 * Adds a reason code to the active client's catalog. Another client may use the same code for its own work. The code
 * joins its group (its first character), so the technicians qualified for the group are qualified for it too.
 */
export async function POST(req: NextRequest) {
  const parsed = await readBody(req, reasonCodeCreate);
  if (!parsed.success) return NextResponse.json({ error: "Give the code, its label, its minutes (1 to 720) and its buffer." }, { status: 400 });
  const clientId = (await activeClient(req)).id;
  try {
    const created = await prisma.$transaction(async tx => {
      const row = await tx.serviceCatalog.create({ data: { ...parsed.data, clientId } });
      await closeGroupQualifications(tx, clientId);
      return row;
    });
    return NextResponse.json(reasonCodeSaved.parse({ code: created.code }), { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return NextResponse.json({ error: `Reason code ${parsed.data.code} already exists.` }, { status: 409 });
    throw error;
  }
}
