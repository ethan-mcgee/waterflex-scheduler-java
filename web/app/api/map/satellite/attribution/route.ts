import { NextRequest } from "next/server";
import { satelliteAttribution } from "@/lib/satelliteTiles";
import { satelliteSettings, viewportQuery } from "@/lib/satelliteTilesCore";

export const dynamic = "force-dynamic";

/** Google's imagery credit for the map's viewport, which the map shows while it draws satellite imagery. Not billed. */
export async function GET(request: NextRequest) {
  const parsed = viewportQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return Response.json({ error: "Give zoom, north, south, east and west" }, { status: 400 });
  const settings = satelliteSettings();
  if (settings === null) return Response.json({ error: "Satellite imagery is not configured." }, { status: 503 });
  const copyright = await satelliteAttribution(settings, parsed.data);
  if (copyright === null) return Response.json({ error: "Imagery credit unavailable" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  return Response.json({ copyright }, { headers: { "Cache-Control": "private, max-age=300" } });
}
