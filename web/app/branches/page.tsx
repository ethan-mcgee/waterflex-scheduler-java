import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { todayInTz } from "@/lib/date";
import { clientTimeZone } from "@/lib/clientTimeZone";
import DealershipSetup from "./DealershipSetup";
import { LiveData } from "@/app/portal/LiveChanges";
import { liveVersion } from "@/lib/liveVersion";

export const dynamic = "force-dynamic";

export default async function DealershipsPage() {
  const clientId = (await activeClient()).id;
  // Read before the branches, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  // Today on the client's clock. Without a branch there is no clock yet, and no depot or assignment to date either.
  const zone = await clientTimeZone(clientId);
  const todayKey = zone === null ? null : new Date(`${todayInTz(zone)}T00:00:00Z`);
  const [metros, depots, dealerships, technicians] = await Promise.all([
    prisma.metro.findMany({ where: { depots: { none: { dealership: { clientId: { not: clientId } } } } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.depot.findMany({ where: { dealership: { clientId } }, include: { endpointPolicies: { orderBy: { effectiveDate: "asc" } } }, orderBy: { name: "asc" } }),
    prisma.dealership.findMany({ where: { clientId }, orderBy: { name: "asc" } }),
    todayKey === null ? [] : prisma.technician.findMany({ where: { clientId, active: true }, select: { depotAssignments: {
      where: { effectiveDate: { lte: todayKey } }, orderBy: { effectiveDate: "desc" }, take: 1,
      select: { depotId: true, depot: { select: { dealershipId: true } } },
    } } }),
  ]);
  const assignments = technicians.map(item => item.depotAssignments[0]).filter(item => item != null);
  return <>
    <LiveData topics={["branches", "roster"]} version={version} />
    <DealershipSetup metros={metros} depots={depots.map(item => {
    if (todayKey === null) throw new Error(`Depot ${item.id} exists, but its client has no time zone`);
    const policy = item.endpointPolicies.filter(candidate => candidate.effectiveDate <= todayKey).at(-1);
    const upcoming = item.endpointPolicies.find(candidate => candidate.effectiveDate > todayKey);
    if (!policy) throw new Error(`Depot ${item.id} is missing a current route policy`);
    return { id: item.id, dealershipId: item.dealershipId, metroId: item.metroId, name: item.name,
      address: { line1: item.addressLine1 ?? "", city: item.addressCity ?? "", state: item.addressState ?? "", postalCode: item.addressPostalCode ?? "" },
      hasSavedAddress: Boolean(item.addressLine1 && item.addressCity && item.addressState && item.addressPostalCode),
      lat: item.lat, lng: item.lng, departure: policy.departure, returnTo: policy.returnTo,
      policyEffectiveDate: policy.effectiveDate.toISOString().slice(0, 10),
      upcomingPolicy: upcoming ? { departure: upcoming.departure, returnTo: upcoming.returnTo,
        effectiveDate: upcoming.effectiveDate.toISOString().slice(0, 10) } : null,
      technicianCount: assignments.filter(a => a.depotId === item.id).length };
  })} dealerships={dealerships.map(item => ({ id: item.id, name: item.name }))} />
  </>;
}
