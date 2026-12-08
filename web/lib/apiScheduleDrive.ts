import { assembleSnapshot, effectiveEndpointPolicy, loadSnapshotFacts, lunchRuleFor } from "./clientSnapshot";
import { scheduleDriveOf } from "./apiScheduleDriveCore";
import { drawRoutes, evaluateRoutes } from "./schedulerApi";
import type { ScheduleDrive } from "./scheduleDrive";

/**
 * The drive times around every visit of one client's metro day, as the scheduler draws the day's routes in their
 * current order, every working technician's start and end points, and each technician's lunch as the scheduler places it
 * around the visits' planned starts. A day with no visits has nothing to draw, and a day without lunches has nothing to
 * time; each is answered without that call.
 */
export async function apiScheduleDrive(clientId: string, metroId: string, serviceDate: string): Promise<ScheduleDrive> {
  const facts = await loadSnapshotFacts(clientId, metroId, [serviceDate]);
  const snapshot = assembleSnapshot(facts);
  const anchors = (technicianId: string) => effectiveEndpointPolicy(facts, technicianId, serviceDate);
  // The order of the client's lunch rule on this date holds whether or not lunch is on: it says which visit each drive
  // is drawn with. The rule is dated, so a pending change draws from its own date on.
  const { order } = lunchRuleFor(facts, serviceDate);
  // Lunch times come from the scheduler, which geometry does not ask; the call is made only on lunch days. The visits are
  // drawn at their stored planned starts, so the lunch is placed around those starts rather than the day timed again:
  // a change to the client's lunch rule moves the lunch on the page, never a visit, and a technician-day that leaves its
  // lunch no room is named rather than hiding the others' lunches.
  const timed = snapshot.technicianDays.some(day => day.serviceDate === serviceDate && day.lunch !== undefined)
    ? evaluateRoutes(clientId, { serviceDate, snapshot, keepPlannedStarts: true }) : Promise.resolve(null);
  if (!snapshot.appointments.some(item => item.serviceDate === serviceDate)) return scheduleDriveOf(serviceDate, snapshot, null, anchors, await timed, order);
  const [drawn, evaluated] = await Promise.all([drawRoutes(clientId, { serviceDate, snapshot }), timed]);
  return scheduleDriveOf(serviceDate, snapshot, drawn, anchors, evaluated, order);
}
