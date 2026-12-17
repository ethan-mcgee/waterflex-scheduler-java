import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { relayTile } from "@/lib/satelliteTiles";
import { parseTile, satelliteSettings } from "@/lib/satelliteTilesCore";

export const dynamic = "force-dynamic";

/** One Google satellite tile for the portal's maps, counted against the month's cap (lib/satelliteTiles.ts). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ z: string; x: string; y: string }> }) {
  const { z, x, y } = await params;
  const tile = parseTile(z, x, y);
  if (tile === null) return Response.json({ error: "No such tile" }, { status: 400 });
  const settings = satelliteSettings();
  if (settings === null) return Response.json({ error: "Satellite imagery is not configured." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return relayTile(prisma, settings, tile, { ifNoneMatch: request.headers.get("if-none-match"), signal: request.signal });
}
