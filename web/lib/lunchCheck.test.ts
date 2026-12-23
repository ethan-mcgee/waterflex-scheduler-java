import { test } from "node:test";
import assert from "node:assert/strict";
import { jsonLines, lunchCheckLine, NOT_STARTED, readLunchCheck, withLine, type LunchCheckLine, type LunchCheckProgress } from "./lunchCheck";

const START: LunchCheckLine = { kind: "start", today: "2027-01-11", immediateDate: "2027-01-12", dates: ["2027-01-12", "2027-01-13"], axis: { start: 660, end: 810 } };
const free = (serviceDate: string): LunchCheckLine => ({ kind: "day", serviceDate, blocked: [] });
const full = (serviceDate: string): LunchCheckLine => ({ kind: "day", serviceDate, blocked: [{ technicianId: "a", name: "Riley Tran", color: "#2563eb", photoUrl: null, reason: "NO_ROOM_FOR_LUNCH",
  line: { parts: [{ kind: "visit", start: 660, end: 700 }, { kind: "free", start: 700, end: 715 }], freeMinutes: 15 } }] });
const done = (startDate: string): LunchCheckLine => ({ kind: "done", startDate });
const after = (...lines: LunchCheckLine[]) => lines.reduce(withLine, NOT_STARTED);
/** The lines as bytes, cut every `size` of them. */
function stream(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({ start(controller) { for (let index = 0; index < bytes.length; index += size) controller.enqueue(bytes.slice(index, index + size)); controller.close(); } });
}
const text = (...lines: unknown[]) => lines.map(line => `${JSON.stringify(line)}\n`).join("");

test("a check is read line by line, wherever its pieces are cut", async () => {
  const lines = [START, full("2027-01-12"), free("2027-01-13"), done("2027-01-13")];
  for (const size of [1, 7, 10_000]) {
    const seen: LunchCheckProgress[] = [], end = await readLunchCheck(stream(text(...lines), size), progress => { seen.push(progress); });
    assert.equal(seen.length, 4);
    assert.deepEqual(end, { start: START, days: [lines[1], lines[2]], end: lines[3] });
  }
  const named: unknown[] = [];
  for await (const line of jsonLines(stream(text({ name: "Zoë" }), 1))) named.push(line);
  assert.deepEqual(named, [{ name: "Zoë" }], "A letter of several bytes may be cut in two");
});

test("a check that breaks off has no end, and one cut off in a line is a fault", async () => {
  const broken = await readLunchCheck(stream(text(START, free("2027-01-12")), 5), () => undefined);
  assert.equal(broken.end, null);
  await assert.rejects(readLunchCheck(stream(`${text(START)}{"kind":"da`, 5), () => undefined), /middle of a line/);
  await assert.rejects(readLunchCheck(stream("<html>\n", 5), () => undefined));
});

test("lines that cannot follow each other are refused", () => {
  assert.throws(() => after(free("2027-01-12")), /before it started/);
  assert.throws(() => after(START, START), /started twice/);
  assert.throws(() => after(START, free("2027-01-13")), /out of turn/);
  assert.throws(() => after(START, free("2027-01-12"), done("2027-01-12")), /before every booked day/);
  assert.throws(() => after(START, free("2027-01-12"), free("2027-01-13"), done("2027-01-12"), done("2027-01-12")), /after its last line/);
  assert.throws(() => after(START, free("2027-01-12"), full("2027-01-13"), done("2027-01-13")), /does not follow/, "It cannot start on a day it breaks");
  assert.throws(() => after(START, free("2027-01-12"), free("2027-01-13"), done("2027-01-20")), /does not follow/, "Nothing is in the way, so it can start at once");
  assert.equal(after(START, full("2027-01-12"), free("2027-01-13"), done("2027-01-13")).end?.kind, "done");
  assert.equal(after(START, { kind: "refused", message: "Busy", busy: true }).end?.kind, "refused");
});

test("a line with something missing, extra or impossible is not one of a check's", () => {
  const day = full("2027-01-12");
  if (day.kind !== "day") throw new Error("Expected a day");
  const [blocked] = day.blocked;
  assert.equal(lunchCheckLine.safeParse(day).success, true);
  for (const change of [{ line: undefined }, { photoUrl: undefined }, { photoUrl: "" }, { name: "" }, { reason: "TIRED" }, { reason: "PLANNED_STARTS_NOT_KEPT" }, { line: { parts: [{ kind: "visit", start: 700, end: 700 }], freeMinutes: 0 } },
    { line: { parts: [], freeMinutes: undefined } }, { line: { parts: [{ kind: "lunch", start: 1, end: 2 }], freeMinutes: null } }, { more: 1 }])
    assert.equal(lunchCheckLine.safeParse({ ...day, blocked: [{ ...blocked, ...change }] }).success, false, JSON.stringify(change));
  assert.equal(lunchCheckLine.safeParse({ ...day, blocked: [{ ...blocked, line: null }] }).success, true, "A day that could not be drawn says so");
  assert.equal(lunchCheckLine.safeParse({ ...START, axis: { start: 810, end: 810 } }).success, false);
});
