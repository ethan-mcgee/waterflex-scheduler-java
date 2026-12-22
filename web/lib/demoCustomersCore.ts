import { required } from "./contracts";
import { addCalendarDays } from "./date";
import { createSeededRandom, isWeekday, OMAHA_FAKE_LOCATIONS, randomLocationForCall, shuffleSeeded } from "./fakeDataCore";
import { ACTIVITY_TYPES, TASK_TYPES } from "./customerTasksCore";

/**
 * The fictional customers of the default client's demo (scripts/seed-demo-customers.ts): who they are, the visits they
 * had, and what is noted and to do for them. Everything here is plain data worked out from today's date and a fixed
 * seed. Every visit is on a day before today, so the demo never takes part in scheduling or optimizing.
 */

export const DEMO_ID_PREFIX = "demo-";
export const DEMO_CUSTOMERS = 40;
const SEED = 20261221;
const FIRST_NUMBER = 1001;
/** How many past weekdays the visits are spread over. */
const PAST_WEEKDAYS = 45;
/** A technician's visits start at 8 a.m., 11 a.m. and 2 p.m., so the longest one, three hours, never meets the next. */
const SLOTS = [{ start: 480, window: [480, 720] }, { start: 660, window: [600, 840] }, { start: 840, window: [780, 1020] }] as const;
const LONGEST_MIN = 180;
/** The latest visits stay unfinished, as they would before anyone reviews them; the rest are done but for a few cancelled. */
const UNFINISHED = 6, CANCELLED_EVERY = 11;

const NAMES = ["Avery Bennett", "Blake Campbell", "Cameron Diaz-Reed", "Drew Edwards", "Emerson Foster", "Finley Garcia", "Harper Hayes", "Jordan Johnson",
  "Kai Kim", "Logan Lewis", "Morgan Mitchell", "Parker Nguyen", "Quinn Owens", "Reese Patel", "Rowan Rivera", "Sawyer Sullivan", "Alex Turner", "Casey Underwood",
  "Dana Vargas", "Elliot Walsh", "Frankie Young", "Gray Zimmerman", "Hollis Abbott", "Indigo Barnes", "Jamie Carver", "Kendall Dalton", "Lane Ellison",
  "Marlowe Finch", "Noel Granger", "Oakley Hobbs", "Peyton Ingram", "Remy Jarvis", "Sage Keller", "Tatum Lowell", "Val Mercer", "Wren Norwood", "Ari Osborne",
  "Bellamy Pryor", "Corey Quimby", "Devon Ramsey"] as const;
const REMARKS = ["Most of the time the customer is out until noon. Call the cell phone first.", "Dog in the back yard. Ring the bell before opening the gate.",
  "The softener is in the basement, behind the furnace.", "Asks for the same technician when possible."] as const;
const TASKS = [["Reinstall the tank before the next delivery", "Check what happened to the old one."], ["Send the water test results", "Include the full list of minerals."],
  ["Call back about the filter price", null], ["Confirm the new gate code", null]] as const;
const ACTIVITIES = ["Called to move the delivery. Will not be home on the day.", "Low tank pressure reported. Told the driver.", "The customer missed the driver and asked for another visit.",
  "Explained the new rate. It applies from the next annual bill.", "Asked how often the filter should be replaced."] as const;
export const DEMO_STAFF = "Demo Staff";

export interface DemoVisit {
  id: string; technicianId: string; code: string; durationMin: number; date: string; startMin: number; windowStartMin: number; windowEndMin: number; sequence: number;
  status: "COMPLETED" | "SCHEDULED" | "CANCELLED"; requestedOn: string; callFirst: boolean;
}
export interface DemoCustomer {
  id: string; accountNumber: string; name: string; firstName: string; lastName: string; phone: string | null; email: string | null;
  line1: string; city: string; state: string; postalCode: string; location: { lat: number; lng: number } | null; remark: string | null; textOptOut: boolean;
  visits: DemoVisit[];
  tasks: { id: string; type: (typeof TASK_TYPES)[number]; dueDate: string; subject: string; description: string | null; assignee: string | null; repeatMonths: number | null }[];
  activities: { id: string; type: (typeof ACTIVITY_TYPES)[number]; date: string; minute: number; callerName: string | null; description: string }[];
}

/**
 * The demo as of `today`. `technicians` do the visits and `codes` are what they are for; `busy` are the days
 * ("<technician id>|<date>") on which a technician already has visits, which the demo leaves alone.
 */
export function planDemoCustomers({ today, technicians, codes, busy }: {
  today: string; technicians: readonly string[]; codes: readonly { code: string; minutes: number }[]; busy: ReadonlySet<string>;
}): DemoCustomer[] {
  if (technicians.length === 0) throw new Error("The demo needs an active technician to have done its visits");
  const offered = codes.filter(code => code.minutes <= LONGEST_MIN);
  if (offered.length === 0) throw new Error(`The demo needs an active reason code of at most ${LONGEST_MIN} minutes`);
  const random = createSeededRandom(SEED);
  const pick = <T,>(values: readonly T[]): T => required(values[Math.floor(random() * values.length)], "demo choice");

  const weekdays: string[] = [];
  for (let date = addCalendarDays(today, -1); weekdays.length < PAST_WEEKDAYS; date = addCalendarDays(date, -1)) if (isWeekday(date)) weekdays.push(date);
  const places = shuffleSeeded(weekdays.flatMap(date => technicians.filter(technician => !busy.has(`${technician}|${date}`))
    .flatMap(technicianId => SLOTS.map((slot, index) => ({ date, technicianId, slot, sequence: index })))), random);

  const customers = NAMES.slice(0, DEMO_CUSTOMERS).map((name, index): DemoCustomer => {
    const id = `${DEMO_ID_PREFIX}${FIRST_NUMBER + index}`;
    const place = randomLocationForCall(pick(OMAHA_FAKE_LOCATIONS), random);
    const [firstName = name, ...rest] = name.split(" ");
    const lastName = rest.join(" ");
    // WaterFlex's real accounts lack things too: the last ones have no coordinates or no contact details, and so no visits.
    const located = index < DEMO_CUSTOMERS - 2, reachable = index !== DEMO_CUSTOMERS - 3;
    const visits = !located || !reachable ? [] : Array.from({ length: 1 + Math.floor(random() * 3) }, (_, visit) => {
      const spot = places.pop(), code = pick(offered);
      return spot === undefined ? [] : [{ id: `${id}-job-${visit + 1}`, technicianId: spot.technicianId, code: code.code, durationMin: code.minutes, date: spot.date, startMin: spot.slot.start,
        windowStartMin: spot.slot.window[0], windowEndMin: spot.slot.window[1], sequence: spot.sequence, status: "COMPLETED" as const,
        requestedOn: addCalendarDays(spot.date, -3 - Math.floor(random() * 10)), callFirst: random() < 0.4 }];
    }).flat();
    const task = index % 3 === 0 ? pick(TASKS) : null;
    return { id, accountNumber: `DEMO-${FIRST_NUMBER + index}`, name, firstName, lastName,
      phone: reachable ? `402-555-${String(101 + index).padStart(4, "0")}` : null,
      email: reachable ? `${firstName}.${lastName}@example.invalid`.toLowerCase() : null,
      line1: place.line1, city: place.city, state: place.state, postalCode: place.postalCode, location: located ? { lat: place.lat, lng: place.lng } : null,
      remark: index % 4 === 0 ? pick(REMARKS) : null, textOptOut: index % 9 === 4, visits,
      tasks: task === null ? [] : [{ id: `${id}-task-1`, type: pick(TASK_TYPES), dueDate: addCalendarDays(today, Math.floor(random() * 30) - 8), subject: task[0], description: task[1],
        assignee: random() < 0.6 ? DEMO_STAFF : null, repeatMonths: index % 6 === 0 ? 3 : null }],
      activities: Array.from({ length: Math.floor(random() * 4) }, (_, activity) => ({ id: `${id}-activity-${activity + 1}`, type: pick(ACTIVITY_TYPES),
        date: addCalendarDays(today, -1 - Math.floor(random() * 90)), minute: 480 + Math.floor(random() * 540), callerName: random() < 0.5 ? name : null, description: pick(ACTIVITIES) })) };
  });

  const latestFirst = customers.flatMap(customer => customer.visits).sort((a, b) => b.date.localeCompare(a.date) || b.startMin - a.startMin || a.id.localeCompare(b.id));
  latestFirst.forEach((visit, index) => { visit.status = index < UNFINISHED ? "SCHEDULED" : index % CANCELLED_EVERY === 0 ? "CANCELLED" : "COMPLETED"; });
  return customers;
}
