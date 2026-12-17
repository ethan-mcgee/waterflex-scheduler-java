import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readBody, text } from "@/lib/contracts";
import { activeClient } from "@/lib/activeClient";
import { clientNominatimUrl } from "@/lib/clientMapView";
import { nominatimUrlFor } from "@/lib/metroServices";
import { prisma } from "@/lib/prisma";
import { addressLookupResponse } from "@/lib/technicianHome";

/** A home or depot address; a depot form names the metro it is choosing, since a client's first depot has no region yet. */
const lookup = z.object({ line1: text, city: text, state: text, postalCode: text, metroId: z.string().trim().min(1).optional() }).strict();

export async function POST(request: NextRequest) {
  const parsed = await readBody(request, lookup);
  if (!parsed.success) return NextResponse.json({ error: "Enter a complete street address" }, { status: 400 });
  const { metroId, ...address } = parsed.data;
  if (metroId !== undefined && (await prisma.metro.count({ where: { id: metroId } })) === 0)
    return NextResponse.json({ error: "Metro not found" }, { status: 404 });
  const nominatim = metroId !== undefined ? nominatimUrlFor(metroId) : await clientNominatimUrl((await activeClient(request)).id);
  return addressLookupResponse(address, nominatim);
}
