import { cookies } from "next/headers";
import { photoUrl } from "@/lib/technicianPhotoCore";
import { date as dateContract } from "@/lib/contracts";
import { DISPATCH_DAY_COOKIE, DISPATCH_DAYS_COOKIE, DISPATCH_PLAN_COOKIE, DISPATCH_VIEW_COOKIE, rememberedDay, rememberedDaysChoice, rememberedPlan,
  rememberedPlanView } from "@/lib/dispatchMemoryCore";
import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { mondayOfWeek, todayInTz, tomorrowInTz } from "@/lib/date";
import { scheduleVersion } from "@/lib/scheduleVersion";
import { overnightReview } from "@/lib/overnightReview";
import { frozen } from "@/lib/apiTimeOffCore";
import { activeRun } from "@/lib/overnight";
import { CATEGORY_SELECT, categoryRef } from "@/lib/reasonCodeCategories";
import { shownMinutes } from "@/lib/reasonCodesCore";
import { loadSolverSettings } from "@/lib/clientSettingsStore";
import { MapPinOff } from "lucide-react";
import DispatchBoard from "@/app/dispatch/DispatchBoard";
import { EmptyState } from "@/app/portal/ui";

export const dynamic = "force-dynamic";

/**
 * Work orders, Optimize: the dispatch board, where a metro day's routes are optimized, reviewed and committed, and the
 * overnight run's plans for the days ahead are approved or denied.
 */
export default async function OptimizePage({
  searchParams: query,
}: {
  searchParams: Promise<{ date?: string; metroId?: string }>;
}) {
  const searchParams = await query;
  const clientId = (await activeClient()).id;
  const metros = await prisma.metro.findMany({ where: { depots: { some: { dealership: { clientId } } } }, orderBy: { name: "asc" } });
  // The board shows one metro: the client's first, or `?metroId=`. There is no metro selector.
  // Revise when a client has depots across multiple metros.
  const metro = searchParams.metroId ? metros.find(item => item.id === searchParams.metroId) : metros[0];
  if (!metro) {
    return (
      <EmptyState icon={MapPinOff} title={searchParams.metroId ? "Selected metro is unavailable." : "No metro configured yet."}>
        {searchParams.metroId ? "It belongs to another dealership or no longer exists." : "Add a depot under Branches to optimize its routes."}
      </EmptyState>
    );
  }

  // A link's own day wins; else the day last viewed this session, so leaving the board and coming back keeps it; else
  // tomorrow, the day a dispatcher plans.
  const jar = await cookies();
  const date = searchParams.date ?? rememberedDay(jar.get(DISPATCH_DAY_COOKIE)?.value) ?? tomorrowInTz(metro.timezone);
  if (!dateContract.safeParse(date).success) return <p role="alert">Invalid date.</p>;
  const dayStart = new Date(`${date}T00:00:00.000Z`);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  const candidates = await prisma.technician.findMany({
    where: { clientId, active: true },
    include: { photo: { select: { updatedAt: true } }, depotAssignments: { where: { effectiveDate: { lte: dayStart } }, include: { depot: { select: { metroId: true } } }, orderBy: { effectiveDate: "desc" }, take: 1 } },
    orderBy: { name: "asc" },
  });
  const technicians = candidates.filter(tech => tech.depotAssignments[0]?.depot.metroId === metro.id);

  const appointments = await prisma.appointment.findMany({
    where: {
      technicianId: { in: technicians.map((t) => t.id) },
      serviceDate: { gte: dayStart, lt: dayEnd },
      cancelledAt: null,
    },
    include: {
      job: {
        include: {
          customer: true,
          service: { include: { category: { select: CATEGORY_SELECT } } },
          address: true,
        },
      },
    },
    orderBy: { plannedStart: "asc" },
  });

  // The optimize progress bar fills over the configured search time; without settings it has no length to fill.
  const settings = await loadSolverSettings(clientId);
  const searchSeconds = settings === null ? null : settings.costSearchSeconds + settings.fairnessSearchSeconds;

  // The latest overnight run's days in this metro that are not yet frozen, for the dispatcher to approve or deny. One
  // clock for the page, so the column and the board agree on whether today is frozen.
  const now = new Date();
  const today = todayInTz(metro.timezone, now);
  const review = await overnightReview(clientId, metro.id, metro.timezone, now);
  // A run still waiting or running, which may have no days here yet: the column shows it so it can be cancelled.
  const active = await activeRun(clientId);
  // The day's week as the board was rendered with it, so it reloads the routes when a booking or another dispatcher
  // changes them.
  const monday = mondayOfWeek(date);
  const version = await scheduleVersion(clientId, monday);

  const boardTechnicians = technicians.map((t) => ({
    id: t.id,
    name: t.name,
    color: t.color,
    photoUrl: photoUrl(t.id, t.photo?.updatedAt ?? null),
    homeLat: t.homeLat,
    homeLng: t.homeLng,
    shiftStartMin: t.shiftStartMin,
    shiftEndMin: t.shiftEndMin,
  }));

  const boardAppointments = appointments
    .map((a) => ({
      id: a.id,
      technicianId: a.technicianId,
      sequence: a.sequence,
      windowStart: a.windowStart.toISOString(),
      windowEnd: a.windowEnd.toISOString(),
      plannedStart: a.plannedStart.toISOString(),
      plannedEnd: a.plannedEnd.toISOString(),
      customerName: `${a.job.customer.firstName} ${a.job.customer.lastName}`,
      serviceName: a.job.service.name,
      category: categoryRef(a.job.service.category),
      addressLine: [a.job.address.line1, a.job.address.line2, a.job.address.city].filter(Boolean).join(", "),
      lat: a.job.address.lat,
      lng: a.job.address.lng,
      allottedMin: shownMinutes(a.job),
      geocodePrecision: a.job.address.geocodePrecision,
      pinConfirmedAt: a.job.address.pinConfirmedAt?.toISOString() ?? null,
      jobStatus: a.job.status,
    }));

  // Keyed by client and metro day, so switching dealership or moving to another day starts the board fresh: two clients
  // may serve the same metro, and a plan held on the board belongs to the client that made it.
  return <DispatchBoard
    key={`${clientId}|${metro.id}|${date}`}
    metroId={metro.id}
    searchSeconds={searchSeconds}
    timezone={metro.timezone}
    date={date}
    dayFrozen={frozen(date, now, metro.timezone)}
    rememberedPlan={rememberedPlan(jar.get(DISPATCH_PLAN_COOKIE)?.value)}
    rememberedView={rememberedPlanView(jar.get(DISPATCH_VIEW_COOKIE)?.value)}
    rememberedDaysChoice={rememberedDaysChoice(jar.get(DISPATCH_DAYS_COOKIE)?.value)}
    technicians={boardTechnicians}
    appointments={boardAppointments}
    review={review}
    schedule={{ monday, version }}
    activeRun={active}
    today={today}
  />;
}
