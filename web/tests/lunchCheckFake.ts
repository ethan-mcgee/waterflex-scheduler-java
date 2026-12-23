import { expect, type Page } from "./portalTest";
import type { BlockedTechnician, LunchCheckLine } from "../lib/lunchCheck";

/**
 * A lunch check whose lines a test sends one at a time. The browser suite has no scheduler, so the check of booked days
 * answers here, through the same stream the page reads from the portal.
 */
export interface FakeCheck { say: (...lines: LunchCheckLine[]) => Promise<void>; breakOff: () => Promise<void>; asked: () => Promise<unknown[]>; stopped: () => Promise<boolean> }

declare global { interface Window { lunchCheckFake?: { asked: unknown[]; stream: ReadableStreamDefaultController<Uint8Array> | null; stopped: boolean } } }

export async function fakeCheck(page: Page): Promise<FakeCheck> {
  await page.addInitScript(() => {
    const fake: NonNullable<Window["lunchCheckFake"]> = window.lunchCheckFake = { asked: [], stream: null, stopped: false }, real = window.fetch;
    window.fetch = (input, init) => {
      if (input !== "/api/clients/lunch-rule/check") return real(input, init);
      fake.asked.push(typeof init?.body === "string" ? JSON.parse(init.body) as unknown : null);
      fake.stopped = false;
      const body = new ReadableStream<Uint8Array>({ start(controller) { fake.stream = controller; } });
      init?.signal?.addEventListener("abort", () => { fake.stopped = true; fake.stream?.error(new DOMException("Stopped", "AbortError")); });
      return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } }));
    };
  });
  return {
    say: async (...lines) => {
      await expect.poll(() => page.evaluate(() => window.lunchCheckFake?.stream !== null)).toBe(true);
      await page.evaluate(text => { window.lunchCheckFake?.stream?.enqueue(new TextEncoder().encode(text)); }, lines.map(line => `${JSON.stringify(line)}\n`).join(""));
      if (lines.at(-1)?.kind === "done" || lines.at(-1)?.kind === "refused") await page.evaluate(() => { const fake = window.lunchCheckFake; fake?.stream?.close(); if (fake) fake.stream = null; });
    },
    breakOff: () => page.evaluate(() => { const fake = window.lunchCheckFake; fake?.stream?.close(); if (fake) fake.stream = null; }),
    asked: () => page.evaluate(() => window.lunchCheckFake?.asked ?? []),
    stopped: () => page.evaluate(() => window.lunchCheckFake?.stopped ?? false),
  };
}

export const AXIS = { start: 660, end: 810 };
/** Made-up technicians without room for a lunch, each with a different free time. */
const PEOPLE = [["Riley Tran", "#2563eb", 15], ["Sam Ortiz", "#0891b2", 10], ["Casey Lin", "#059669", 5], ["Jordan Hale", "#7c3aed", 20], ["Morgan Reyes", "#db2777", 0], ["Avery Novak", "#65a30d", 25]] as const;
export function withoutRoom(count: number, from = 0): BlockedTechnician[] {
  return Array.from({ length: count }, (_, index) => {
    const [name, color, free] = PEOPLE[(from + index) % PEOPLE.length] ?? PEOPLE[0], at = 680 + index * 3;
    return { technicianId: `made-up-${(from + index) % PEOPLE.length}`, name, color, photoUrl: null, reason: "NO_ROOM_FOR_LUNCH" as const,
      line: { freeMinutes: free, parts: [{ kind: "visit" as const, start: 660, end: at }, ...free === 0 ? [] : [{ kind: "free" as const, start: at, end: at + free }], { kind: "drive" as const, start: at + free, end: at + free + 20 },
        { kind: "visit" as const, start: at + free + 20, end: 790 }, { kind: "drive" as const, start: 790, end: 810 }] } };
  });
}

/** Weekdays from `first` on. */
export function weekdays(first: string, count: number): string[] {
  const dates: string[] = [];
  for (let date = new Date(`${first}T12:00:00Z`); dates.length < count; date = new Date(date.getTime() + 86_400_000)) if (date.getUTCDay() % 6 !== 0) dates.push(date.toISOString().slice(0, 10));
  return dates;
}
