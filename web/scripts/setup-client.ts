// Sets up a client from a committed spec (scripts/clients/<id>.json): the client, its metro, one dealership with its
// depots and their endpoint policy, its technicians, and optimizer settings and a lunch rule copied from another client so
// it can be scheduled at once. It can be run again: rows are matched by their IDs (technicians by external ID) and
// brought back to the spec, and nothing the spec does not name is changed.
//   npx tsx scripts/setup-client.ts --spec scripts/clients/hurst-water.json
// Each technician is qualified for every active reason code the client has, so import the client's reason codes
// (import-reason-codes.ts --client <id>) and run this again to qualify them. The metro's time zone is the zone at the
// depots' pins, never typed; a spec whose depots straddle two zones is refused.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { createPrismaClient } from "../lib/portalDatabase";
import { timeZoneAt } from "../lib/timeZone";
import { clientTimeZone } from "../lib/clientTimeZone";
import { technicianColor } from "../lib/technicianColor";
import { initialAvailability } from "../lib/technicianAvailability";
import { bookingSettingsOf, routingSettingsOf, solverSettingsInput } from "../lib/clientSettings";
import { createSolverSettings } from "../lib/clientSettingsStore";
import { FIRST_LUNCH_RULE_DATE } from "../lib/lunchBreak";

const prisma = createPrismaClient();
const FIRST_DAY = new Date("1900-01-01T00:00:00Z");

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/);
const anchor = z.enum(["HOME", "DEPOT"]);
const spec = z.object({
  client: z.object({ id: slug, name: z.string().trim().min(1) }).strict(),
  metro: z.object({ id: slug, name: z.string().trim().min(1), serviceRadiusMi: z.number().positive().max(300) }).strict(),
  dealership: z.object({ id: slug, name: z.string().trim().min(1) }).strict(),
  depots: z.array(z.object({
    id: slug, name: z.string().trim().min(1),
    address: z.object({ line1: z.string().trim().min(1), city: z.string().trim().min(1), state: z.string().length(2), postalCode: z.string().regex(/^\d{5}$/) }).strict(),
    pin: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict(),
  }).strict()).min(1),
  endpointPolicy: z.object({ departure: anchor, returnTo: anchor }).strict(),
  shift: z.object({ startMin: z.int().min(0).max(1439), endMin: z.int().min(1).max(1440), weekdays: z.array(z.int().min(1).max(5)) }).strict()
    .refine(shift => shift.startMin < shift.endMin, "A shift starts before it ends")
    .refine(shift => shift.weekdays.length === 5 && new Set(shift.weekdays).size === 5, "Technicians start on the Monday to Friday template"),
  technicians: z.array(z.object({ code: z.string().regex(/^[A-Za-z0-9]{1,20}$/), name: z.string().trim().min(1), depot: slug }).strict()).min(1),
  copySettingsFrom: slug,
}).strict();
type Spec = z.infer<typeof spec>;

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
}

/** The one zone every depot pin is in. */
function zoneOf(input: Spec): string {
  const zones = new Set(input.depots.map(depot => timeZoneAt(depot.pin.lat, depot.pin.lng)));
  const [zone, ...others] = zones;
  if (zone === undefined || others.length > 0) throw new Error(`The depots are in more than one time zone (${[...zones].join(", ")}); a client keeps one clock`);
  return zone;
}

async function setUpSettings(clientId: string, from: string): Promise<string> {
  if ((await prisma.clientSolverSettings.findUnique({ where: { clientId }, select: { clientId: true } })) !== null) return "kept";
  const source = await prisma.clientSolverSettings.findUnique({ where: { clientId: from } });
  if (source === null) throw new Error(`Client ${from} has no optimizer settings to copy`);
  const input = solverSettingsInput.parse({ ...bookingSettingsOf(source), ...routingSettingsOf(source) });
  // The lunch rule the source client has in effect now becomes the new client's first (and only) rule.
  const lunch = await prisma.clientLunchRule.findFirst({ where: { clientId: from, effectiveDate: { lte: new Date() } }, orderBy: { effectiveDate: "desc" } });
  if (lunch === null) throw new Error(`Client ${from} has no lunch rule in effect to copy`);
  const saved = await createSolverSettings(clientId, input);
  if (!("saved" in saved)) throw new Error("Another save created this client's settings first; run again");
  await prisma.clientLunchRule.update({ where: { clientId_effectiveDate: { clientId, effectiveDate: FIRST_LUNCH_RULE_DATE } }, data: {
    enabled: lunch.enabled, durationMinutes: lunch.durationMinutes, earliestStartMinute: lunch.earliestStartMinute,
    latestEndMinute: lunch.latestEndMinute, order: lunch.order } });
  return `copied from ${from}`;
}

async function main() {
  const file = option(process.argv.slice(2), "--spec");
  if (file === undefined) throw new Error("Usage: --spec <scripts/clients/<id>.json>");
  const input = spec.parse(JSON.parse(readFileSync(file, "utf8")) as unknown);
  const depotIds = new Set(input.depots.map(depot => depot.id));
  for (const technician of input.technicians)
    if (!depotIds.has(technician.depot)) throw new Error(`Technician ${technician.code} names depot ${technician.depot}, which the spec does not have`);
  const zone = zoneOf(input);

  const { client, metro, dealership } = input;
  await prisma.client.upsert({ where: { id: client.id }, create: client, update: { name: client.name } });
  // A client keeps one clock: branches it already has must be on the spec's.
  const clock = await clientTimeZone(client.id, prisma);
  if (clock !== null && clock !== zone) throw new Error(`${client.id} already runs on ${clock}, but the spec's depots are in ${zone}`);
  const existingMetro = await prisma.metro.findUnique({ where: { id: metro.id } });
  if (existingMetro !== null && existingMetro.timezone !== zone)
    throw new Error(`Metro ${metro.id} runs on ${existingMetro.timezone}, but the depots are in ${zone}`);
  const state = input.depots[0]?.address.state ?? null;
  await prisma.metro.upsert({ where: { id: metro.id }, create: { ...metro, timezone: zone, stateCode: state },
    update: { name: metro.name, serviceRadiusMi: metro.serviceRadiusMi } });
  const knownDealership = await prisma.dealership.findUnique({ where: { id: dealership.id }, select: { clientId: true } });
  if (knownDealership !== null && knownDealership.clientId !== client.id) throw new Error(`Dealership ${dealership.id} belongs to ${knownDealership.clientId}`);
  await prisma.dealership.upsert({ where: { id: dealership.id }, create: { ...dealership, clientId: client.id }, update: { name: dealership.name } });

  for (const depot of input.depots) {
    // A pin at a city center is a placeholder: it stays unconfirmed until someone places it on the Branches page.
    const fields = { metroId: metro.id, dealershipId: dealership.id, name: depot.name, lat: depot.pin.lat, lng: depot.pin.lng,
      addressLine1: depot.address.line1, addressCity: depot.address.city, addressState: depot.address.state, addressPostalCode: depot.address.postalCode };
    const known = await prisma.depot.findUnique({ where: { id: depot.id }, select: { pinConfirmedAt: true } });
    if (known === null) await prisma.depot.create({ data: { id: depot.id, ...fields } });
    // A pin confirmed in the portal is the owner's; the spec's placeholder never moves it back.
    else await prisma.depot.update({ where: { id: depot.id }, data: known.pinConfirmedAt === null ? fields : { name: depot.name } });
    await prisma.depotEndpointPolicy.upsert({ where: { depotId_effectiveDate: { depotId: depot.id, effectiveDate: FIRST_DAY } },
      create: { depotId: depot.id, effectiveDate: FIRST_DAY, ...input.endpointPolicy }, update: {} });
  }

  const codes = await prisma.serviceCatalog.findMany({ where: { clientId: client.id, active: true }, select: { id: true } });
  for (const technician of input.technicians) {
    const depot = input.depots.find(item => item.id === technician.depot);
    if (depot === undefined) throw new Error(`No depot ${technician.depot}`);
    const externalId = `${client.id}:${technician.code}`;
    const known = await prisma.technician.findUnique({ where: { externalId }, select: { id: true, clientId: true } });
    if (known !== null && known.clientId !== client.id) throw new Error(`Technician ${externalId} belongs to ${known.clientId}`);
    // No home address is known, and the day starts and ends at the depot, so the home pin is the depot's.
    const row = known ?? await prisma.technician.create({ data: { clientId: client.id, externalId, name: technician.name, color: "#000000",
      homeLat: depot.pin.lat, homeLng: depot.pin.lng, shiftStartMin: input.shift.startMin, shiftEndMin: input.shift.endMin,
      availabilityVersions: initialAvailability(input.shift.startMin, input.shift.endMin),
      depotAssignments: { create: { depotId: depot.id, effectiveDate: FIRST_DAY } } }, select: { id: true, clientId: true } });
    if (known === null) await prisma.technician.update({ where: { id: row.id }, data: { color: technicianColor(row.id) } });
    else await prisma.technician.update({ where: { id: row.id }, data: { name: technician.name } });
    await prisma.technicianQualification.createMany({ data: codes.map(code => ({ technicianId: row.id, serviceId: code.id })), skipDuplicates: true });
  }

  const settings = await setUpSettings(client.id, input.copySettingsFrom);
  console.log(`${client.name} (${client.id}): metro ${metro.id} on ${zone}, ${input.depots.length} depots, ${input.technicians.length} technicians, `
    + `settings ${settings}.`);
  if (codes.length === 0) console.log(`No active reason codes yet: import them with import-reason-codes.ts --client ${client.id}, then run this again to qualify the technicians.`);
  else console.log(`Technicians are qualified for all ${codes.length} active reason codes.`);
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
