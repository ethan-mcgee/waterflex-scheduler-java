import { NextRequest, NextResponse } from "next/server";
import { createTechnicianRequest, readBody } from "@/lib/contracts";
import { resolveHomeLocation } from "@/lib/technicianHome";
import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { widenToGroups } from "@/lib/reasonCodeGroups";

export async function POST(request: NextRequest) {
  const parsed = await readBody(request, createTechnicianRequest);
  if (!parsed.success) return NextResponse.json({ error: "Invalid technician profile or weekly availability" }, { status: 400 });
  const input = parsed.data;
  const client = await activeClient(request);
  const [depot, services, catalog] = await Promise.all([
    prisma.depot.findFirst({ where: { id: input.depotId, dealership: { clientId: client.id } } }),
    // Only the client's own active codes qualify; another client's code is as unknown as a made-up one.
    prisma.serviceCatalog.findMany({ where: { id: { in: input.qualifications }, clientId: client.id, active: true }, select: { id: true } }),
    prisma.serviceCatalog.findMany({ where: { clientId: client.id }, select: { id: true, code: true } }),
  ]);
  if (!depot || services.length !== input.qualifications.length)
    return NextResponse.json({ error: "Invalid metro, dealership, depot, or qualification" }, { status: 400 });
  // A technician is qualified for whole reason code groups: a code named qualifies for every code of its group.
  const qualified = widenToGroups(input.qualifications, catalog);
  const resolved = await resolveHomeLocation({ address: input.address, confirmedPin: input.confirmedPin,
    manuallyConfirmed: input.manuallyConfirmed, metroId: depot.metroId });
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  const firstAvailable = input.days.find(day => day.available);
  if (!firstAvailable || firstAvailable.shiftStartMin == null || firstAvailable.shiftEndMin == null)
    return NextResponse.json({ error: "Valid shift hours are required" }, { status: 400 });
  const technician = await prisma.technician.create({ data: { clientId: client.id,
    name: input.name, email: input.email ?? null, phone: input.phone ?? null,
    bio: input.bio ?? null, color: input.color, ...resolved.location,
    shiftStartMin: firstAvailable.shiftStartMin, shiftEndMin: firstAvailable.shiftEndMin,
    qualifications: { create: qualified.map(serviceId => ({ serviceId })) },
    depotAssignments: { create: { depotId: depot.id, effectiveDate: new Date("1900-01-01T00:00:00Z") } },
    availabilityVersions: { create: { effectiveDate: new Date("1900-01-01T00:00:00Z"),
      days: { create: input.days.map(day => ({ dayOfWeek: day.dayOfWeek, available: day.available,
        shiftStartMin: day.shiftStartMin, shiftEndMin: day.shiftEndMin })) } } },
  }, select: { id: true } });
  return NextResponse.json({ success: true, id: technician.id }, { status: 201 });
}
