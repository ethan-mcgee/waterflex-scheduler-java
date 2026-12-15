import { geocodeAddress } from "../lib/geocode";
import { clientNominatimUrl } from "../lib/clientMapView";
import { prisma } from "../lib/prisma";

const apply = process.argv.includes("--apply");

/** Each client's Nominatim, looked up once: its main branch's metro's, or null while it has no branch. */
const lookups = new Map<string, Promise<string | null>>();
function clientLookup(clientId: string): Promise<string | null> {
  let lookup = lookups.get(clientId);
  if (lookup === undefined) { lookup = clientNominatimUrl(clientId); lookups.set(clientId, lookup); }
  return lookup;
}

async function main() {
  const addresses = await prisma.address.findMany({
    where: { geocodePrecision: "APPROXIMATE" },
    include: { customer: { select: { clientId: true } } },
    orderBy: { createdAt: "asc" },
  });

  if (addresses.length === 0) {
    console.log("No approximate addresses need geocoding.");
    return;
  }

  let matched = 0;
  for (const address of addresses) {
    // An address is looked up in the region of its client's main branch; one that has none cannot be placed.
    const result = await geocodeAddress(address, await clientLookup(address.customer.clientId));
    if (!result) {
      console.warn(`No match for address ${address.id}.`);
      continue;
    }

    matched += 1;
    if (apply) {
      await prisma.address.update({
        where: { id: address.id },
        data: {
          lat: result.lat,
          lng: result.lng,
          geocodePrecision: result.precision,
          geocodedAt: new Date(),
        },
      });
    }
    console.log(`${apply ? "Updated" : "Would update"} address ${address.id}.`);
  }

  console.log(`${apply ? "Updated" : "Matched"} ${matched} of ${addresses.length} address(es).`);
  if (!apply) console.log("Run again with --apply to save these coordinates.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
