import { assembleSnapshot, effectiveEndpointPolicy, loadSnapshotFacts } from "./clientSnapshot";
import { storedLunchRule } from "./clientSettings";
import { scheduleDriveOf } from "./apiScheduleDriveCore";
import { drawRoutes, evaluateRoutes } from "./schedulerApi";
import type { ScheduleDrive } from "./scheduleDrive";

/**
 * The drive times around every visit of one client's metro day, as the scheduler draws the day's routes in their
 * current order, every working technician's start and end points, and each technician's lunch as the scheduler times it.
 * A day with no visits has nothing to draw, and a day without lunches has nothing to time; each is answered without that call.
 */
export async function apiScheduleDrive(clientId: string, metroId: string, serviceDate: string): Promise<ScheduleDrive> {
  const facts = await loadSnapshotFacts(clientId, metroId, [serviceDate]);
  const snapshot = assembleSnapshot(facts);
  const anchors = (technicianId: string) => effectiveEndpointPolicy(facts, technicianId, serviceDate);
  // The client's order holds whether or not lunch is on: it says which visit each drive is drawn with.
  const { order } = storedLunchRule(facts.settings);
  // Lunch times come from timing the current order, which geometry does not do; the call is made only on lunch days.
  const timed = snapshot.technicianDays.some(day => day.serviceDate === serviceDate && day.lunch !== undefined)
    ? evaluateRoutes(clientId, { serviceDate, snapshot }) : Promise.resolve(null);
  if (!snapshot.appointments.some(item => item.serviceDate === serviceDate)) return scheduleDriveOf(serviceDate, snapshot, null, anchors, await timed, order);
  const [drawn, evaluated] = await Promise.all([drawRoutes(clientId, { serviceDate, snapshot }), timed]);
  return scheduleDriveOf(serviceDate, snapshot, drawn, anchors, evaluated, order);
}
