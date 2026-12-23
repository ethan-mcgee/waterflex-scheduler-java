import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { assembleSnapshot, loadSnapshotFacts } from "./clientSnapshot";
import { clientTimeZone } from "./clientTimeZone";
import { DispatchRefused, refusedFor } from "./apiDispatch";
import { required } from "./contracts";
import { ChangeRefused } from "./apiMasterDataCore";
import { currentLastModified } from "./apiReceipt";
import { bookedDays } from "./apiRetime";
import { frozen } from "./apiTimeOffCore";
import { todayInTz } from "./date";
import { lunchRuleColumns, lunchRuleOn, lunchRuleValues, sameLunchRule, storedLunchVersion, validateLunchVersions,
  type LunchRule, type LunchRuleVersion } from "./lunchBreak";
import { affectedDays, cancelledVersions, changedDates, currentAndUpcoming, immediateDate, proposedVersions, ruleKey, soonestSafeDate,
  type AffectedDay } from "./lunchRuleChangeCore";
import { evaluateRoutes, type RouteEvaluation } from "./schedulerApi";

/**
 * Changing a client's dated lunch rule. Every booked technician-day whose rule a change moves is evaluated by the
 * scheduler at its planned starts (POST /api/v1/routes/evaluate with keepPlannedStarts) under the rule in effect and
 * under the change; a day that holds now and would not is affected. Applied now, a change with any affected day is
 * refused; applied from the soonest safe date, it starts the day after the last one. The
 * save finds the same booked days, versions and technician-day changes again inside its transaction, so a booking or
 * edit made meanwhile refuses it rather than slipping past the check.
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
 * What a change would do applied now, and the soonest date it breaks no booked day. `soonest.date` is `now.date` when
 * nothing is affected, otherwise the day after the last affected day. `unchanged` is true when it moves no date's rule.
 */
export interface LunchRuleCheck {
  now: { date: string; affected: NamedAffectedDay[] };
  soonest: { date: string };
  unchanged: boolean;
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

interface Evaluated {
  /** The affected technician-days of each proposal, in the order given. */
  affected: AffectedDay[][];
  /** Every booked technician-day on or after the start, by date, as the check found them. */
  booked: Map<string, string[]>;
  /** The change time of every technician-day the check evaluated, as exact text. */
  checked: Map<string, string>;
}

async function technicianIds(db: Prisma.TransactionClient, clientId: string): Promise<string[]> {
  return (await db.technician.findMany({ where: { clientId }, select: { id: true }, orderBy: { id: "asc" } })).map(row => row.id);
}

/**
 * Evaluates every booked technician-day from `from` whose rule a proposal moves, once under the rules in effect and once
 * under each distinct proposed rule, metro by metro.
 */
async function evaluate(clientId: string, current: readonly LunchRuleVersion[], proposals: readonly LunchRuleVersion[][], from: string): Promise<Evaluated> {
  const booked = await bookedDays(prisma, await technicianIds(prisma, clientId), from);
  const dates = [...new Set(proposals.flatMap(proposal => changedDates(current, proposal, booked.keys())))].sort();
  const affected = proposals.map(() => [] as AffectedDay[]);
  const checked = new Map<string, string>();
  if (dates.length === 0) return { affected, booked, checked };
  const metros = await prisma.depot.findMany({ where: { dealership: { clientId } }, select: { metroId: true }, distinct: ["metroId"], orderBy: { metroId: "asc" } });
  try {
    for (const { metroId } of metros) {
      const facts = await loadSnapshotFacts(clientId, metroId, dates);
      const timed = new Map<string, RouteEvaluation>();
      const timedUnder = async (date: string, versions: readonly LunchRuleVersion[]): Promise<RouteEvaluation | null> => {
        const snapshot = assembleSnapshot({ ...facts, lunchRules: [...versions], dates: [date] });
        if (!snapshot.appointments.some(item => item.serviceDate === date)) return null;
        for (const day of snapshot.technicianDays) checked.set(`${day.technicianId}|${day.serviceDate}`, day.lastModified);
        const key = `${date}|${ruleKey(lunchRuleOn(versions, date))}`;
        const known = timed.get(key);
        if (known !== undefined) return known;
        const evaluation = await evaluateRoutes(clientId, { serviceDate: date, snapshot, keepPlannedStarts: true });
        timed.set(key, evaluation);
        return evaluation;
      };
      for (const date of dates) {
        const before = await timedUnder(date, current);
        if (before === null) continue;
        for (const [index, proposal] of proposals.entries()) {
          if (sameLunchRule(lunchRuleOn(current, date), lunchRuleOn(proposal, date))) continue;
          const after = await timedUnder(date, proposal);
          if (after === null) throw new Error(`The booked day ${date} lost its appointments between two evaluations`);
          affected[index]?.push(...affectedDays(date, before, after));
        }
      }
    }
  } catch (error) {
    if (error instanceof ChangeRefused) throw error;
    try { refusedFor(error); }
    catch (refused) { if (refused instanceof DispatchRefused) throw new ChangeRefused(refused.status, refused.message); throw refused; }
  }
  return { affected, booked, checked };
}

async function named(clientId: string, days: readonly AffectedDay[]): Promise<NamedAffectedDay[]> {
  const ids = [...new Set(days.map(day => day.technicianId))];
  const rows = ids.length === 0 ? [] : await prisma.technician.findMany({ where: { clientId, id: { in: ids } }, select: { id: true, name: true } });
  const names = new Map(rows.map(row => [row.id, row.name]));
  return days.map(day => {
    const technicianName = names.get(day.technicianId);
    if (technicianName === undefined) throw new Error(`Technician ${day.technicianId} is not the client's`);
    return { ...day, technicianName };
  }).sort((a, b) => a.serviceDate.localeCompare(b.serviceDate) || a.technicianName.localeCompare(b.technicianName));
}

/** What `rule` would break applied now, and the soonest date it breaks nothing. Reads only. */
export async function checkLunchRule(clientId: string, rule: LunchRule, now = new Date()): Promise<LunchRuleCheck> {
  const times = await clock(clientId, now);
  const current = await loadVersions(prisma, clientId);
  currentAndUpcoming(current, times.today);
  const immediate = proposedVersions(current, times.today, times.immediate, rule);
  const affected = required((await evaluate(clientId, current, [immediate], times.today)).affected[0], "The immediate change's affected days");
  // Every later start puts the same rule on the dates from it on, so one comparison with the rule in effect answers both.
  return { now: { date: times.immediate, affected: await named(clientId, affected) },
    soonest: { date: soonestSafeDate(times.immediate, affected) }, unchanged: sameVersions(immediate, current) };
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
  if (change.seen !== undefined) {
    // The transaction below refuses a save if the rule moves after this read, so comparing here covers the whole span.
    const shown = currentAndUpcoming(current, times.today);
    const key = (version: LunchRuleVersionView) => `${version.effectiveDate}|${ruleKey(version.rule)}`;
    if ([shown.current, ...shown.upcoming].map(version => key(view(version))).join(",") !== change.seen.map(key).join(","))
      throw new ChangeRefused(409, SEEN_CHANGED);
  }
  let proposal: LunchRuleVersion[];
  try {
    proposal = change.kind === "CANCEL" ? cancelledVersions(current, times.today) : proposedVersions(current, times.today, times.immediate, change.rule);
  } catch (error) {
    throw new ChangeRefused(409, error instanceof Error ? error.message : "This lunch rule change cannot be made");
  }
  const result = await evaluate(clientId, current, [proposal], times.today);
  const affected = required(result.affected[0], "The change's affected days");
  if (change.kind === "SOONEST") {
    // The days a later start breaks are these, from it on (soonestSafeDate), so the soonest start breaks none and the
    // evaluation above already holds every booked day and change time the save must find unchanged.
    const soonest = soonestSafeDate(times.immediate, affected);
    if (soonest !== change.date) throw new ChangeRefused(409, CHANGED);
    proposal = proposedVersions(current, times.today, soonest, change.rule);
  } else if (affected.length > 0) throw new LunchRuleRefused(await named(clientId, affected));
  const checkedDays = [...result.checked.keys()].map(key => {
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
      if (!sameBooked(await bookedDays(tx, await technicianIds(tx, clientId), times.today), result.booked)) throw new ChangeRefused(409, CHANGED);
      const changes = await currentLastModified(tx, checkedDays);
      for (const [key, lastModified] of result.checked) if (changes.get(key) !== lastModified) throw new ChangeRefused(409, CHANGED);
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
