import { z } from "zod";
import { UNHELD_REASONS } from "./lunchBreak";

/**
 * What a check of a lunch rule change says while it runs (POST /api/clients/lunch-rule/check), one JSON object a line:
 * `start` with the booked days it will look at, `day` as each is answered, and `done` with the date the change can start
 * on, or `refused` when it could not go on. Browser-safe, so the page checks every line before it shows it. A check
 * without its last line did not finish, whatever it said until then.
 */

const minute = z.int().min(0).max(1440);
const span = { start: minute, end: minute };
const inOrder = (value: { start: number; end: number }) => value.start < value.end;
/** A visit, a drive, or the longest free time a lunch could have had, in minutes of the day where the client is. */
const part = z.object({ kind: z.enum(["visit", "drive", "free"]), ...span }).strict().refine(inOrder, "A part ends after it starts");
/**
 * A technician who holds under the rule in effect and would not under the change. `line` is their day around lunch, null
 * when its drives could not be drawn; `freeMinutes` is null when room for a lunch is not what the day lacks.
 */
const blocked = z.object({ technicianId: z.string().min(1), name: z.string().min(1), color: z.string().min(1), photoUrl: z.string().min(1).nullable(), reason: z.enum(UNHELD_REASONS),
  line: z.object({ parts: z.array(part), freeMinutes: minute.nullable() }).strict().nullable() }).strict()
  .refine(day => day.reason === "NO_ROOM_FOR_LUNCH" || (day.line?.freeMinutes ?? null) === null, "Only a day without room for lunch has free minutes to count");

export const lunchCheckLine = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), today: z.iso.date(),
    /** Today before the 6 a.m. freeze, otherwise tomorrow. */
    immediateDate: z.iso.date(),
    /** The booked days whose lunch the change moves, in order. */
    dates: z.array(z.iso.date()),
    /** The part of a day the technicians' lines show: the lunch window. */
    axis: z.object(span).strict().refine(inOrder, "The lunch window ends after it starts") }).strict(),
  z.object({ kind: z.literal("day"), serviceDate: z.iso.date(), blocked: z.array(blocked) }).strict(),
  z.object({ kind: z.literal("refused"), message: z.string().min(1), /** The scheduler had no room for another call. */ busy: z.boolean() }).strict(),
  z.object({ kind: z.literal("done"), startDate: z.iso.date() }).strict(),
]);
export type LunchCheckLine = z.infer<typeof lunchCheckLine>;
type Of<K extends LunchCheckLine["kind"]> = Extract<LunchCheckLine, { kind: K }>;
export type LunchCheckStart = Of<"start">;
export type LunchCheckDay = Of<"day">;
export type LunchCheckEnd = Of<"done"> | Of<"refused">;
export type BlockedTechnician = LunchCheckDay["blocked"][number];
export type DayLine = NonNullable<BlockedTechnician["line"]>;
export type DayPart = DayLine["parts"][number];

/** A check as far as it has come. */
export interface LunchCheckProgress { start: LunchCheckStart | null; days: readonly LunchCheckDay[]; end: LunchCheckEnd | null }
export const NOT_STARTED: LunchCheckProgress = { start: null, days: [], end: null };

/** The check with one more line. A line that cannot follow the ones before it is a fault, not something to work around. */
export function withLine(progress: LunchCheckProgress, line: LunchCheckLine): LunchCheckProgress {
  if (progress.end !== null) throw new Error("The lunch check went on after its last line");
  if (line.kind === "start") {
    if (progress.start !== null) throw new Error("The lunch check started twice");
    return { ...progress, start: line };
  }
  if (line.kind === "refused") return { ...progress, end: line };
  const { start, days } = progress;
  if (start === null) throw new Error("The lunch check answered before it started");
  if (line.kind === "day") {
    if (start.dates[days.length] !== line.serviceDate) throw new Error(`The lunch check answered for ${line.serviceDate} out of turn`);
    return { ...progress, days: [...days, line] };
  }
  if (days.length !== start.dates.length) throw new Error("The lunch check ended before every booked day was answered");
  const last = days.findLast(day => day.blocked.length > 0)?.serviceDate;
  if (last === undefined ? line.startDate !== start.immediateDate : line.startDate <= last) throw new Error("The lunch check's start date does not follow from its days");
  return { ...progress, end: line };
}

/** Whole lines of a stream whose pieces may stop anywhere, also inside a letter. */
export async function* jsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      text += decoder.decode(value, { stream: !done });
      const lines = text.split("\n");
      text = lines.pop() ?? "";
      for (const line of lines) if (line.trim() !== "") yield JSON.parse(line) as unknown;
      if (done) break;
    }
    // Every line the server ends has its newline, so what is left was cut off on the way.
    if (text.trim() !== "") throw new Error("The lunch check was cut off in the middle of a line");
  } finally { await reader.cancel().catch(() => undefined); }
}

/** Reads a check's answer line by line, each once `onProgress` is done with the one before. Throws when a line is not one of the check's, or comes out of turn. */
export async function readLunchCheck(body: ReadableStream<Uint8Array>, onProgress: (progress: LunchCheckProgress) => void | Promise<void>): Promise<LunchCheckProgress> {
  let progress = NOT_STARTED;
  for await (const line of jsonLines(body)) await onProgress(progress = withLine(progress, lunchCheckLine.parse(line)));
  return progress;
}
