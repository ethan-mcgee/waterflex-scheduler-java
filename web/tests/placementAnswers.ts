/** Parts of a placement answer as the scheduler gives them, for tests that answer the portal's placement requests themselves. */

export const totals = (driveMinutes: number, costCents: number) => ({ driveMinutes, meters: driveMinutes * 1000, paidMinutes: 480, costCents, bufferSeconds: 0 });
const leg = (minutes: number) => ({ seconds: minutes * 50, meters: minutes * 900, bufferedMinutes: minutes });
type Start = { plannedStart: string; window: { start: string; end: string }; timed: ReturnType<typeof totals>; keepsWindow?: boolean };

/** A place between two stops of a route (undefined at either end of the day), the minutes it adds, and the starts that hold there. */
export const gap = (after: string | undefined, before: string | undefined, added: number, starts: Start[], replaced = true) => ({
  ...(after === undefined ? {} : { afterAppointmentId: after }), ...(before === undefined ? {} : { beforeAppointmentId: before }), routable: true,
  toJob: leg(added), fromJob: leg(8), ...(replaced ? { replaced: leg(8) } : {}), addedSeconds: added * 50, addedMeters: added * 900, addedBufferedMinutes: added, starts });
