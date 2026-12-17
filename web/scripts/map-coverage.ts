// The coverage a prepared map must hold: every depot's service circle plus the preparation margin. With a manifest it
// checks that the map's bounds hold that coverage. Each metro is its own map, so --metro keeps one metro's depots; a
// map for one region never has to reach another region's depots.
//   npx tsx scripts/map-coverage.ts [--metro <metro-id>] [<manifest.json>]
import { createPrismaClient } from "../lib/portalDatabase";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { coverageBounds } from "../lib/coverage";
import { locationBounds, serviceAreaCircle } from "../lib/contracts";

const prisma = createPrismaClient();

function parseArgs(args: readonly string[]): { metroId: string | null; manifest: string | null } {
  let metroId: string | null = null, manifest: string | null = null;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--metro") {
      const value = args[++index];
      if (value === undefined || value.startsWith("--")) throw new Error("--metro needs a metro ID");
      metroId = value;
    } else if (arg !== undefined && !arg.startsWith("--") && manifest === null) manifest = arg;
    else throw new Error(`Unexpected argument ${arg ?? ""}; usage: [--metro <metro-id>] [<manifest.json>]`);
  }
  return { metroId, manifest };
}

async function main() {
  const { metroId, manifest: file } = parseArgs(process.argv.slice(2));
  if (metroId !== null && (await prisma.metro.findUnique({ where: { id: metroId }, select: { id: true } })) === null)
    throw new Error(`There is no metro ${metroId}`);
  const depots = await prisma.depot.findMany({ where: metroId === null ? {} : { metroId },
    select: { lat: true, lng: true, metro: { select: { serviceRadiusMi: true } } } });
  if (depots.length === 0) throw new Error(metroId === null ? "There are no depots to cover" : `Metro ${metroId} has no depots to cover`);
  const circles = depots.map(d => serviceAreaCircle.parse({ lat: d.lat, lng: d.lng, radiusMi: d.metro.serviceRadiusMi }));
  const coverage = { circles, marginMi: 10, bounds: coverageBounds(circles, 10) };
  if (file !== null) {
    const manifest = z.object({ coverage: z.object({ bounds: locationBounds }) }).parse(JSON.parse(readFileSync(file, "utf8")));
    const b = manifest.coverage.bounds, current = coverage.bounds;
    if (b.west > current.west || b.east < current.east || b.south > current.south || b.north < current.north)
      throw new Error("Prepared maps do not cover current depots, radii, and preparation margin");
  }
  console.log(JSON.stringify(coverage));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
