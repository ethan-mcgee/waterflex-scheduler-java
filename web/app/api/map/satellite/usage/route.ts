import { prisma } from "@/lib/prisma";
import { tilesUsed } from "@/lib/satelliteTiles";
import { billingMonth, satelliteSettings } from "@/lib/satelliteTilesCore";

export const dynamic = "force-dynamic";

/** How many satellite tiles this billing month has used, against the cap; cap is null while satellite is not configured. */
export async function GET() {
  const settings = satelliteSettings();
  const month = billingMonth(new Date());
  return Response.json({ month, tiles: await tilesUsed(prisma, month), cap: settings?.monthlyCap ?? null }, { headers: { "Cache-Control": "no-store" } });
}
