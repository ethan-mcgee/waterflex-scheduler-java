import type { OvernightRun } from "./contracts";
import { dayText } from "./optimizerExamplesCore";

/**
 * What the Overnight tab says about a run, from the run as the database has it: the days it is going to optimize, what
 * became of each, and how long the rest may take. Nothing here is guessed: a run that has not worked out its days yet
 * has none, and the time left is told only from days this run has finished.
 */

/**
 * Where a run stands for someone who watches it. `queued`: waits for a worker. `silent`: waits, and no worker is
 * running. `planning`: works out which days are booked. `running`: optimizes them. `stalled`: its worker went silent.
 * `finished`, `empty` (no day was booked) and `stopped` (ended early by itself) have ended.
 */
export type RunPhase = "queued" | "silent" | "planning" | "running" | "stalled" | "finished" | "empty" | "stopped";

/** Null for a run someone cancelled, which leaves nothing to watch. */
export function runPhase(run: OvernightRun, workerSilent: boolean): RunPhase | null {
  switch (run.status) {
    case "CANCELLED": return null;
    case "QUEUED": return workerSilent ? "silent" : "queued";
    case "RUNNING": return workerSilent ? "stalled" : run.planned.length === 0 ? "planning" : "running";
    case "ABANDONED": return "stopped";
    case "FINISHED": return run.planned.length === 0 ? "empty" : "finished";
  }
}

export type RunDayState = "done" | "skipped" | "failed" | "now" | "next";
export interface RunDay { key: string; metroId: string; metroName: string; date: string; state: RunDayState; message: string | null }

const STATES = { PROPOSED: "done", SKIPPED: "skipped", FAILED: "failed" } as const;
const keyOf = (day: { metroId: string; serviceDate: string }) => `${day.metroId}|${day.serviceDate}`;

/** The run's days in the order it takes them. The one it is on is the first without a result. */
export function runDays(run: OvernightRun): RunDay[] {
  const results = new Map(run.days.map(day => [keyOf(day), day])), on = run.status === "RUNNING" ? run.planned.findIndex(day => !results.has(keyOf(day))) : -1;
  return run.planned.map((day, index) => {
    const result = results.get(keyOf(day));
    return { key: keyOf(day), metroId: day.metroId, metroName: day.metroName, date: day.serviceDate, message: result?.message ?? null,
      state: result !== undefined ? STATES[result.outcome] : index === on ? "now" : "next" };
  });
}

/** Names a day of a run, and its metro when the run has more than one. */
function nameIn(days: readonly RunDay[]): (day: RunDay) => string {
  const several = new Set(days.map(day => day.metroId)).size > 1;
  return day => several ? `${dayText(day.date)} in ${day.metroName}` : dayText(day.date);
}

const plural = (count: number, one: string, more: string) => count === 1 ? one : more;
const inState = (days: readonly RunDay[], state: RunDayState) => days.filter(day => day.state === state);

export interface RunWords {
  title: string; line: string;
  /** The first day with a better plan to review, which the Optimize page opens on; null when there is none. */
  review: { metroId: string; date: string; text: string } | null;
}

export function runWords(run: OvernightRun, phase: RunPhase): RunWords {
  const days = runDays(run), made = inState(days, "done").length, on = days.find(day => day.state === "now");
  // Whatever a dispatcher has decided about them since, these are the days the run found a better plan for.
  const improved = new Set(run.days.filter(day => day.proposal?.decision === "IMPROVED").map(keyOf)), first = days.find(day => improved.has(day.key));
  const say = (title: string, line: string, review: RunWords["review"] = null): RunWords => ({ title, line, review });
  switch (phase) {
    case "queued": return say("Waiting to Start", "The run is queued and starts in a moment.");
    case "silent": return say("The Run Has Not Started", "The overnight service is not running. Ask an administrator to start it, and this run starts by itself.");
    case "planning": return say("Run in Progress", "Finding the booked days.");
    case "running": return say("Run in Progress", on === undefined ? "Finishing the run." : `Optimizing ${nameIn(days)(on)}.`);
    case "stalled": return say("The Run Is Not Moving", "The overnight service stopped answering. Ask an administrator to start it again.");
    case "empty": return say("Run Finished", "No days are booked, so there was nothing to optimize.");
    case "finished": return made === 0 ? say("Run Finished", "No days were optimized.")
      : first === undefined ? say("Run Finished", `${made} ${plural(made, "day", "days")} optimized. No better ${plural(made, "plan was", "plans were")} found.`)
      : say("Run Finished", `${made} ${plural(made, "day", "days")} optimized.`, { metroId: first.metroId, date: first.date, text: `Review ${plural(made, "it", "them")} on the` });
    case "stopped": return say("The Run Stopped Early", `The run stopped before it finished. ${made === 0 ? "No days were optimized."
      : `${made} ${plural(made, "day was", "days were")} optimized${first === undefined ? "" : ` and ${plural(made, "waits", "wait")} for review`}.`}`);
  }
}

/** One line for the days a run skipped and one for those it could not optimize, with the reason when they share one. */
export function runNotes(run: OvernightRun): { state: "skipped" | "failed"; text: string }[] {
  const days = runDays(run), name = nameIn(days);
  return (["skipped", "failed"] as const).flatMap(state => {
    const [first, second, ...rest] = inState(days, state);
    if (first === undefined) return [];
    const who = second === undefined ? name(first) : rest.length === 0 ? `${name(first)} and ${name(second)}` : `${name(first)} and ${rest.length + 1} more days`;
    const reason = [second, ...rest].every(day => day === undefined || day.message === first.message) ? first.message : null;
    const what = state === "failed" ? "could not be optimized" : second === undefined ? "was skipped" : "were skipped";
    return [{ state, text: `${who} ${what}.${reason === null ? "" : ` ${reason}`}` }];
  });
}

export function progressText(run: OvernightRun): string {
  return `${inState(runDays(run), "done").length} of ${run.planned.length} ${plural(run.planned.length, "day", "days")} optimized`;
}

/** How long a day of this run has taken so far, by the days it optimized: one it skipped takes no time. Null before the first. */
export function usualDayMs(run: OvernightRun): number | null {
  let from = run.startedAt, spent = 0, count = 0;
  for (const day of [...run.days].sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))) {
    if (day.outcome === "PROPOSED" && from !== null) { spent += Date.parse(day.finishedAt) - Date.parse(from); count++; }
    from = day.finishedAt;
  }
  return count === 0 ? null : spent / count;
}

/** "About 6 min left", or null while the run has not finished a day to tell it from. */
export function timeLeftText(run: OvernightRun): string | null {
  const each = usualDayMs(run), left = runDays(run).filter(day => day.state === "now" || day.state === "next").length;
  return each === null || left === 0 ? null : `About ${Math.max(1, Math.ceil(each * left / 60_000))} min left`;
}
