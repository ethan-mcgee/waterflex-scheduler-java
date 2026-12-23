import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { assembleSnapshot, loadSnapshotFacts } from "./clientSnapshot";
import { clientTimeZone } from "./clientTimeZone";
import { DispatchRefused, refusedFor } from "./apiDispatch";
import { drawnStretches } from "./apiScheduleDriveCore";
import { ChangeRefused } from "./apiMasterDataCore";
import { currentLastModified } from "./apiReceipt";
import { bookedDays } from "./apiRetime";
import { frozen } from "./apiTimeOffCore";
import { todayInTz } from "./date";
import { lunchRuleColumns, lunchRuleOn, lunchRuleValues, sameLunchRule, storedLunchVersion, validateLunchVersions,
  type LunchRule, type LunchRuleVersion } from "./lunchBreak";
import type { BlockedTechnician, LunchCheckLine } from "./lunchCheck";
import { lunchLine } from "./lunchRoomCore";
import { affectedDays, cancelledVersions, changedDates, currentAndUpcoming, immediateDate, proposedVersions, ruleKey, soonestSafeDate,
  type AffectedDay } from "./lunchRuleChangeCore";
import type { PublicSnapshot } from "./publicApi";
import { drawRoutes, evaluateRoutes, SchedulerApiError, type RouteEvaluation } from "./schedulerApi";
import { photoUrl } from "./technicianPhotoCore";

/**
 * Changing a client's dated lunch rule. Every booked technician-day whose rule a change moves is evaluated by the
 * scheduler at its planned starts (POST /api/v1/routes/evaluate with keepPlannedStarts) under the rule in effect and
 * under the change; a day that holds now and would not is affected. Applied now, a change with any affected day is
 * refused; applied from the soonest safe date, it starts the day after the last one. A check and a save go through the
 * booked days with the same generator, so they cannot disagree; the check passes each day on as it is answered. The save
 * finds the same booked days, versions and technician-day changes again inside its transaction, so a booking or edit
 * made meanwhile refuses it rather than slipping past the check.
 */

const CHANGED = "The schedule or the lunch rule changed while this change was checked. Check it again.";
const SEEN_CHANGED = "The lunch rule changed elsewhere since this page showed it. Load their changes and check again.";
const stamp = (date: string) => new Date(`${date}T00:00:00Z`);
const dateOf = (version: LunchRuleVersion) => version.effectiveDate.toISOString().slice(0, 10);

/** A refusal that names the booked technician-days the change would break. */
export class LunchRuleRefused extends ChangeRefused {
  constructor(readonly affected: NamedAffectedDay[]) {
    super(409, `${affected.length} booked technician-day${affected.length === 1 ? "" : "s"} would not hold under this lunch rule.`);
    this.name = "LunchRuleRefused";
  }
}

export interface NamedAffectedDay extends AffectedDay { technicianName: string }
/** What the check draws a technician with. */
interface Look { color: string; photo: string | null }

/** A version as the page shows it. */
export interface LunchRuleVersionView { effectiveDate: string; rule: LunchRule }

/** The client's lunch rule today, the changes still to come in date order, and the date an immediate change starts on. */
export interface LunchRuleState {
  today: string;
  current: LunchRuleVersionView;
  upcoming: LunchRuleVersionView[];
  /** Today before the 6 a.m. freeze, otherwise tomorrow: where an immediate change starts. */
  immediateDate: string;
}

/**
 * A save: from the immediate date, from the soonest safe date the page was shown, or cancelling the last change.
 * `seen`, when given, is the rule today and the changes to come as the page showed them: the save is refused if they
 * have changed since, so a change made elsewhere is never overwritten unseen.
 */
export type LunchRuleSave = ({ kind: "NOW"; rule: LunchRule } | { kind: "SOONEST"; rule: LunchRule; date: string } | { kind: "CANCEL" })
  & { seen?: readonly LunchRuleVersionView[] };

interface Clock { now: Date; today: string; immediate: string }

async function clock(clientId: string, now: Date): Promise<Clock> {
  // The save locks the settings row, so a client without one cannot change its lunch rule.
  const settings = await prisma.clientSolverSettings.findUnique({ where: { clientId }, select: { clientId: true } });
  if (settings === null) throw new ChangeRefused(409, "This client has no optimizer settings; save them first");
  // Lunch minutes are the client's wall clock, and its dates turn over at the client's midnight.
  const zone = await clientTimeZone(clientId);
  if (zone === null) throw new ChangeRefused(409, "This client has no branch yet, so its time zone is unknown; add a branch first");
  const today = todayInTz(zone, now);
  return { now, today, immediate: immediateDate(today, frozen(today, now, zone)) };
}

async function loadVersions(db: Prisma.TransactionClient, clientId: string): Promise<LunchRuleVersion[]> {
  const rows = await db.clientLunchRule.findMany({ where: { clientId }, select: lunchRuleColumns });
  try { return validateLunchVersions(rows.map(storedLunchVersion)); }
  catch (error) { throw new ChangeRefused(409, `The client's lunch rule needs attention: ${error instanceof Error ? error.message : "it is invalid"}`); }
}

const view = (version: LunchRuleVersion): LunchRuleVersionView => ({ effectiveDate: dateOf(version), rule: version.rule });

/** The client's lunch rule as it stands. */
export async function lunchRuleState(clientId: string, now = new Date()): Promise<LunchRuleState> {
  const times = await clock(clientId, now);
  const { current, upcoming } = currentAndUpcoming(await loadVersions(prisma, clientId), times.today);
  return { today: times.today, current: view(current), upcoming: upcoming.map(view), immediateDate: times.immediate };
}

async function technicianIds(db: Prisma.TransactionClient, clientId: string): Promise<string[]> {
  return (await db.technician.findMany({ where: { clientId }, select: { id: true }, orderBy: { id: "asc" } })).map(row => row.id);
}

/** One booked day under a change: the technician-days it breaks, with the snapshot of the metro each works in. */
interface EvaluatedDay { serviceDate: string; metros: Array<{ snapshot: PublicSnapshot; affected: AffectedDay[] }> }
const affectedOn = (day: EvaluatedDay) => day.metros.flatMap(metro => metro.affected);

/** The booked days a change moves the rule of, in order, and every booked technician-day as the check found them. */
interface MovedDays { booked: Map<string, string[]>; dates: string[] }
async function movedDays(clientId: string, current: readonly LunchRuleVersion[], proposal: readonly LunchRuleVersion[], from: string): Promise<MovedDays> {
  const booked = await bookedDays(prisma, await technicianIds(prisma, clientId), from);
  return { booked, dates: changedDates(current, proposal, booked.keys()) };
}

/**
 * Evaluates `dates` one after another under the change, and under the rules in effect wherever the change leaves
 * someone out. The metros' facts are read once, so every day is answered from the same moment. `checked` takes the change
 * time of every technician-day looked at, as exact text.
 */
async function* evaluateDays(clientId: string, current: readonly LunchRuleVersion[], proposal: readonly LunchRuleVersion[], dates: readonly string[],
  checked: Map<string, string>): AsyncGenerator<EvaluatedDay> {
  if (dates.length === 0) return;
  try {
    const metros = await prisma.depot.findMany({ where: { dealership: { clientId } }, select: { metroId: true }, distinct: ["metroId"], orderBy: { metroId: "asc" } });
    const facts = [];
    for (const { metroId } of metros) facts.push(await loadSnapshotFacts(clientId, metroId, [...dates]));
    for (const serviceDate of dates) {
      const day: EvaluatedDay = { serviceDate, metros: [] };
      for (const metro of facts) {
        const under = (versions: readonly LunchRuleVersion[]) => assembleSnapshot({ ...metro, lunchRules: [...versions], dates: [serviceDate] });
        const evaluate = (snapshot: PublicSnapshot): Promise<RouteEvaluation> => evaluateRoutes(clientId, { serviceDate, snapshot, keepPlannedStarts: true });
        const snapshot = under(proposal);
        if (!snapshot.appointments.some(item => item.serviceDate === serviceDate)) continue;
        for (const each of snapshot.technicianDays) checked.set(`${each.technicianId}|${each.serviceDate}`, each.lastModified);
        const after = await evaluate(snapshot);
        // A day that holds whole under the change is not broken by it, whatever it does now.
        const before = after.unheldTechnicianDays?.length === 0 ? after : await evaluate(under(current));
        day.metros.push({ snapshot, affected: affectedDays(serviceDate, before, after) });
      }
      yield day;
    }
  } catch (error) {
    if (error instanceof ChangeRefused) throw error;
    try { refusedFor(error); }
    catch (refused) { if (refused instanceof DispatchRefused) throw new ChangeRefused(refused.status, refused.message); throw refused; }
  }
}

async function named(clientId: string, days: readonly AffectedDay[]): Promise<Array<NamedAffectedDay & Look>> {
  const ids = [...new Set(days.map(day => day.technicianId))];
  const rows = ids.length === 0 ? [] : await prisma.technician.findMany({ where: { clientId, id: { in: ids } }, select: { id: true, name: true, color: true, photo: { select: { updatedAt: true } } } });
  const technicians = new Map(rows.map(row => [row.id, row]));
  return days.map(day => {
    const technician = technicians.get(day.technicianId);
    if (technician === undefined) throw new Error(`Technician ${day.technicianId} is not the client's`);
    return { ...day, technicianName: technician.name, color: technician.color, photo: photoUrl(technician.id, technician.photo?.updatedAt ?? null) };
  }).sort((a, b) => a.serviceDate.localeCompare(b.serviceDate) || a.technicianName.localeCompare(b.technicianName));
}

/** The rule as the page showed it, against the rule as it stands. A page that sends none is not held to one. */
function refuseUnseen(current: readonly LunchRuleVersion[], today: string, seen: readonly LunchRuleVersionView[] | undefined): void {
  if (seen === undefined) return;
  const shown = currentAndUpcoming(current, today);
  const key = (version: LunchRuleVersionView) => `${version.effectiveDate}|${ruleKey(version.rule)}`;
  if ([shown.current, ...shown.upcoming].map(version => key(view(version))).join(",") !== seen.map(key).join(",")) throw new ChangeRefused(409, SEEN_CHANGED);
}

/** A change to check: a rule from the immediate date on, or cancelling the last change still to come. */
export type LunchRuleChange = { kind: "RULE"; rule: LunchRule } | { kind: "CANCEL" };

function versionsAfter(change: LunchRuleChange, current: readonly LunchRuleVersion[], times: Clock): LunchRuleVersion[] {
  try { return change.kind === "CANCEL" ? cancelledVersions(current, times.today) : proposedVersions(current, times.today, times.immediate, change.rule); }
  catch (error) { throw new ChangeRefused(409, error instanceof Error ? error.message : "This lunch rule change cannot be made"); }
}

/** The part of a day the check shows: the lunch window it tries, or the ones it takes lunch out of. */
function axisOf(current: readonly LunchRuleVersion[], proposal: readonly LunchRuleVersion[], dates: readonly string[], immediate: string): { start: number; end: number } {
  const over = dates.length > 0 ? dates : [immediate], next = over.map(date => lunchRuleOn(proposal, date)).filter(rule => rule.enabled);
  const rules = next.length > 0 ? next : over.map(date => lunchRuleOn(current, date));
  return { start: Math.min(...rules.map(rule => rule.earliestStartMinute)), end: Math.max(...rules.map(rule => rule.latestEndMinute)) };
}

/** Each blocked technician by name, with their day drawn around lunch where the scheduler can draw it. */
async function blockedOn(clientId: string, day: EvaluatedDay, proposal: readonly LunchRuleVersion[], axis: { start: number; end: number }): Promise<BlockedTechnician[]> {
  const { serviceDate } = day, days = await named(clientId, affectedOn(day)), { order } = lunchRuleOn(proposal, serviceDate);
  const lines = new Map<string, BlockedTechnician["line"]>();
  for (const { snapshot, affected } of day.metros) {
    if (affected.length === 0) continue;
    let drawn;
    try { drawn = await drawRoutes(clientId, { serviceDate, snapshot }); }
    catch (error) {
      // The day's answer stands without its picture, which the page then leaves out.
      if (!(error instanceof SchedulerApiError)) throw error;
      console.error("Lunch check could not draw a day", serviceDate, error.code, error.message);
      continue;
    }
    const stretches = drawnStretches(serviceDate, snapshot, drawn);
    for (const { technicianId, reason } of affected) {
      const own = stretches.get(technicianId);
      if (own !== undefined) lines.set(technicianId, lunchLine(snapshot, technicianId, serviceDate, own, reason, order, axis));
    }
  }
  return days.map(({ technicianId, technicianName, color, photo, reason }) => ({ technicianId, name: technicianName, color, photoUrl: photo, reason, line: lines.get(technicianId) ?? null }));
}

/**
 * Checks a change against every booked day it moves, and says each line of the check as it is known. Reads only. What
 * refuses a check before it starts is thrown from here; what stops it on the way is its last line. It stops between two
 * days once `stopped` is.
 */
export async function startLunchCheck(clientId: string, change: LunchRuleChange, seen: readonly LunchRuleVersionView[] | undefined, stopped: AbortSignal, now = new Date()): Promise<AsyncGenerator<LunchCheckLine>> {
  const times = await clock(clientId, now), current = await loadVersions(prisma, clientId);
  refuseUnseen(current, times.today, seen);
  const proposal = versionsAfter(change, current, times), { dates } = await movedDays(clientId, current, proposal, times.today);
  const axis = axisOf(current, proposal, dates, times.immediate);
  return (async function* () {
    yield { kind: "start", today: times.today, immediateDate: times.immediate, dates, axis };
    const affected: AffectedDay[] = [];
    try {
      for await (const day of evaluateDays(clientId, current, proposal, dates, new Map())) {
        if (stopped.aborted) return;
        affected.push(...affectedOn(day));
        yield { kind: "day", serviceDate: day.serviceDate, blocked: affectedOn(day).length === 0 ? [] : await blockedOn(clientId, day, proposal, axis) };
        if (stopped.aborted) return;
      }
    } catch (error) {
      if (!(error instanceof ChangeRefused)) throw error;
      yield { kind: "refused", message: error.message, busy: error.status === 429 };
      return;
    }
    // Every later start puts the same rule on the dates from it on, so one comparison with the rule in effect answers both.
    yield { kind: "done", startDate: soonestSafeDate(times.immediate, affected) };
  })();
}

function sameVersions(left: readonly LunchRuleVersion[], right: readonly LunchRuleVersion[]): boolean {
  const a = validateLunchVersions(left), b = validateLunchVersions(right);
  return a.length === b.length && a.every((version, index) => {
    const other = b[index];
    return other !== undefined && dateOf(version) === dateOf(other) && sameLunchRule(version.rule, other.rule);
  });
}

function sameBooked(left: ReadonlyMap<string, readonly string[]>, right: ReadonlyMap<string, readonly string[]>): boolean {
  if (left.size !== right.size) return false;
  for (const [date, ids] of left) {
    const other = right.get(date);
    if (other === undefined || other.length !== ids.length || other.some((id, index) => id !== ids[index])) return false;
  }
  return true;
}

/**
 * Saves a rule from the immediate date (NOW) or from the soonest date it breaks no booked day (SOONEST), replacing every
 * change from that date on and keeping the ones before it, or cancels the last change still to come (CANCEL). NOW and
 * CANCEL are refused with the affected technician-days when any booked day that holds now would not under them.
 * SOONEST is refused as stale when its soonest date is no longer the one the page was shown, and every save is refused
 * as stale when the schedule or the rule changed since it was checked.
 */
export async function saveLunchRule(clientId: string, change: LunchRuleSave, now = new Date()): Promise<LunchRuleState> {
  const times = await clock(clientId, now);
  const current = await loadVersions(prisma, clientId);
  // The transaction below refuses a save if the rule moves after this read, so comparing here covers the whole span.
  refuseUnseen(current, times.today, change.seen);
  let proposal = versionsAfter(change.kind === "CANCEL" ? change : { kind: "RULE", rule: change.rule }, current, times);
  const { booked, dates } = await movedDays(clientId, current, proposal, times.today), checked = new Map<string, string>(), affected: AffectedDay[] = [];
  for await (const day of evaluateDays(clientId, current, proposal, dates, checked)) affected.push(...affectedOn(day));
  if (change.kind === "SOONEST") {
    // The days a later start breaks are these, from it on (soonestSafeDate), so the soonest start breaks none and the
    // evaluation above already holds every booked day and change time the save must find unchanged.
    const soonest = soonestSafeDate(times.immediate, affected);
    if (soonest !== change.date) throw new ChangeRefused(409, CHANGED);
    proposal = proposedVersions(current, times.today, soonest, change.rule);
  } else if (affected.length > 0)
    throw new LunchRuleRefused((await named(clientId, affected)).map(({ technicianId, technicianName, serviceDate, reason }) => ({ technicianId, technicianName, serviceDate, reason })));
  const checkedDays = [...checked.keys()].map(key => {
    const [technicianId, serviceDate] = key.split("|");
    if (technicianId === undefined || serviceDate === undefined) throw new Error(`Invalid technician-day key ${key}`);
    return { technicianId, serviceDate };
  });
  try {
    await prisma.$transaction(async tx => {
      const locked = await tx.$queryRaw<Array<{ clientId: string }>>(Prisma.sql`
        SELECT "clientId" FROM client_solver_settings WHERE "clientId" = ${clientId} FOR UPDATE`);
      if (locked.length !== 1) throw new ChangeRefused(409, "This client has no optimizer settings; save them first");
      if (!sameVersions(await loadVersions(tx, clientId), current)) throw new ChangeRefused(409, CHANGED);
      if (!sameBooked(await bookedDays(tx, await technicianIds(tx, clientId), times.today), booked)) throw new ChangeRefused(409, CHANGED);
      const changes = await currentLastModified(tx, checkedDays);
      for (const [key, lastModified] of checked) if (changes.get(key) !== lastModified) throw new ChangeRefused(409, CHANGED);
      const kept = new Set(proposal.map(version => `${dateOf(version)}|${ruleKey(version.rule)}`));
      const existing = new Set(current.map(version => `${dateOf(version)}|${ruleKey(version.rule)}`));
      const removed = current.filter(version => !kept.has(`${dateOf(version)}|${ruleKey(version.rule)}`)).map(version => version.effectiveDate);
      if (removed.length > 0) await tx.clientLunchRule.deleteMany({ where: { clientId, effectiveDate: { in: removed } } });
      for (const version of proposal.filter(item => !existing.has(`${dateOf(item)}|${ruleKey(item.rule)}`)))
        await tx.clientLunchRule.create({ data: { clientId, effectiveDate: stamp(dateOf(version)), ...lunchRuleValues(version.rule) } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2034" || error.code === "P2002")) throw new ChangeRefused(409, CHANGED);
    throw error;
  }
  return lunchRuleState(clientId, now);
}
