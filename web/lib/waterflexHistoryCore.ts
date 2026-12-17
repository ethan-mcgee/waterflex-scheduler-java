import { readCsv, type CsvTable, type ImportProblem } from "./waterflexImportCore";
import { haversineMiles } from "./geo";

/**
 * A dealer's WaterFlex work order history (wohistory.csv: one row per visit) turned into what the portal imports: one
 * account per account number, and the dealer's reason codes with how often each was the visit's first complaint. The
 * history has no customer names, phones, emails or ZIP codes; contacts are generated here (plainly fictional, and the
 * same on every run), and ZIP codes are looked up by the caller, never invented.
 */

/** Mistyped and shortened city names in WaterFlex's history, as the USPS spells the place. Keys are upper case. */
export const CITY_FIXES: Readonly<Record<string, string>> = {
  "SN LUIS OBISP": "SAN LUIS OBISPO",
  "SLO": "SAN LUIS OBISPO",
  "SANTA MARGAR": "SANTA MARGARITA",
  "PASO ROBELES": "PASO ROBLES",
  "PASO ROBLE": "PASO ROBLES",
  "TEMPLENTON": "TEMPLETON",
  "ATASADERO": "ATASCADERO",
  "ARROYO": "ARROYO GRANDE",
  "ARROTO GRANDE": "ARROYO GRANDE",
  "ARRAYO GRANDE": "ARROYO GRANDE",
  "LOS ALALMOS": "LOS ALAMOS",
  "AVILA": "AVILA BEACH",
  "PISMO": "PISMO BEACH",
  "LK NACIMIENTO": "LAKE NACIMIENTO",
};

const spaces = (value: string) => value.trim().replace(/\s+/g, " ");

/** The city as the USPS spells it: trimmed, upper case, with the known mistypes fixed. */
export function normalizeCity(raw: string): string {
  const city = spaces(raw).toUpperCase();
  return CITY_FIXES[city] ?? city;
}

export interface HistoryAccount {
  accountNumber: string;
  line1: string;
  city: string;
  state: string;
  /** WaterFlex's coordinates; both null when the history has none (blank, or its 0, 0 placeholder). */
  lat: number | null;
  lng: number | null;
  visits: number;
}

export interface HistoryReasonCode {
  code: string;
  /** The label the history uses most for the code. */
  label: string;
  /** The scheduled duration the history uses most for visits whose first complaint is the code. */
  minutes: number;
  /** Visits whose first complaint is the code; 0 for a code seen only as a second or third complaint. */
  historyCount: number;
}

const COMPLAINTS = [["complaint_1_c", "cmpl_1_desc"], ["complaint_2_c", "cmpl_2_desc"], ["complaint_3_c", "cmpl_3_desc"]] as const;

function columns(table: CsvTable, names: readonly string[]): Map<string, number> {
  const found = new Map<string, number>(), missing: string[] = [];
  for (const name of names) {
    const index = table.header.indexOf(name);
    if (index < 0) missing.push(name); else found.set(name, index);
  }
  if (missing.length > 0) throw new Error(`The history is missing the column${missing.length > 1 ? "s" : ""} ${missing.join(", ")}`);
  return found;
}

function column(at: Map<string, number>, name: string): number {
  const index = at.get(name);
  if (index === undefined) throw new Error(`Column ${name} was not located`);
  return index;
}

/** The most frequent key; ties go to the key seen first, so the answer never depends on Map order quirks. */
function mostUsed<K>(counts: Map<K, number>): K | null {
  let best: K | null = null, bestCount = 0;
  for (const [key, count] of counts) if (count > bestCount) { best = key; bestCount = count; }
  return best;
}

function bump<K>(counts: Map<K, number>, key: K) { counts.set(key, (counts.get(key) ?? 0) + 1); }

/**
 * Reads the history. An account keeps the first row's address (each account has one address in WaterFlex's history);
 * a later row with other coordinates is not an error. A row without an account number, or with coordinates that cannot
 * be read, is reported. A reason code whose duration the history never states is reported and left out, rather than
 * given made-up minutes.
 */
export function readHistory(text: string): { accounts: HistoryAccount[]; reasonCodes: HistoryReasonCode[]; problems: ImportProblem[] } {
  const table = readCsv(text);
  const at = columns(table, ["account_number", "house_number", "street", "city", "state", "lattitude", "longitude", "sched_duration",
    ...COMPLAINTS.flat()]);
  const get = (values: readonly string[], name: string) => spaces(values[column(at, name)] ?? "");
  const accounts = new Map<string, HistoryAccount>(), problems: ImportProblem[] = [];
  const labels = new Map<string, Map<string, number>>(), minutes = new Map<string, Map<number, number>>(), anyMinutes = new Map<string, Map<number, number>>();
  const firstCount = new Map<string, number>();
  for (const { line, values } of table.rows) {
    const accountNumber = get(values, "account_number");
    if (accountNumber === "") { problems.push({ line, message: "No account number" }); continue; }
    const duration = Number(get(values, "sched_duration"));
    const codes: string[] = [];
    for (const [codeColumn, labelColumn] of COMPLAINTS) {
      const code = get(values, codeColumn).toUpperCase();
      if (code === "" || codes.includes(code)) continue;
      codes.push(code);
      const label = get(values, labelColumn);
      if (label !== "") {
        const counts = labels.get(code) ?? new Map<string, number>();
        bump(counts, label); labels.set(code, counts);
      }
      if (Number.isSafeInteger(duration) && duration > 0) {
        const counts = anyMinutes.get(code) ?? new Map<number, number>();
        bump(counts, duration); anyMinutes.set(code, counts);
      }
    }
    const first = codes[0];
    if (first !== undefined) {
      bump(firstCount, first);
      if (Number.isSafeInteger(duration) && duration > 0) {
        const counts = minutes.get(first) ?? new Map<number, number>();
        bump(counts, duration); minutes.set(first, counts);
      }
    }
    const known = accounts.get(accountNumber);
    if (known !== undefined) { known.visits++; continue; }
    const street = get(values, "street"), city = get(values, "city"), state = get(values, "state").toUpperCase();
    if (street === "" || city === "" || state === "") { problems.push({ line, message: `Account ${accountNumber} has no street, city or state` }); continue; }
    const latText = get(values, "lattitude"), lngText = get(values, "longitude");
    let lat: number | null = null, lng: number | null = null;
    if (latText !== "" || lngText !== "") {
      const parsedLat = Number(latText), parsedLng = Number(lngText);
      if (latText === "" || lngText === "" || !Number.isFinite(parsedLat) || !Number.isFinite(parsedLng) || Math.abs(parsedLat) > 90 || Math.abs(parsedLng) > 180) {
        problems.push({ line, message: `Account ${accountNumber} has coordinates that cannot be read` }); continue;
      }
      if (!(parsedLat === 0 && parsedLng === 0)) { lat = parsedLat; lng = parsedLng; }
    }
    const houseNumber = get(values, "house_number");
    accounts.set(accountNumber, { accountNumber, line1: houseNumber === "" ? street : `${houseNumber} ${street}`,
      city: normalizeCity(city), state, lat, lng, visits: 1 });
  }
  const reasonCodes: HistoryReasonCode[] = [];
  for (const code of [...labels.keys(), ...anyMinutes.keys()].filter((item, index, all) => all.indexOf(item) === index).sort()) {
    const label = mostUsed(labels.get(code) ?? new Map<string, number>());
    const usual = mostUsed(minutes.get(code) ?? new Map<number, number>()) ?? mostUsed(anyMinutes.get(code) ?? new Map<number, number>());
    if (label === null) { problems.push({ line: 0, message: `Reason code ${code} has no label in the history; it is left out` }); continue; }
    if (usual === null) { problems.push({ line: 0, message: `Reason code ${code} has no scheduled duration in the history; it is left out` }); continue; }
    reasonCodes.push({ code, label, minutes: usual, historyCount: firstCount.get(code) ?? 0 });
  }
  return { accounts: [...accounts.values()], reasonCodes, problems };
}

const FIRST_NAMES = ["Alex", "Ana", "Andre", "Beth", "Bianca", "Brian", "Carla", "Carlos", "Chris", "Dana", "Daniel", "Diego", "Elena",
  "Emily", "Eric", "Gloria", "Grace", "Hector", "Helen", "Ian", "Irene", "Jacob", "Jamie", "Jason", "Jenna", "Jorge", "Julia", "Karen",
  "Kevin", "Laura", "Leo", "Linda", "Lucia", "Marcus", "Maria", "Mark", "Megan", "Miguel", "Nancy", "Nora", "Oscar", "Pam", "Paul",
  "Rachel", "Ramon", "Rebecca", "Robert", "Rosa", "Ryan", "Sandra", "Sara", "Scott", "Sofia", "Steve", "Teresa", "Tom", "Vanessa",
  "Victor", "Wendy", "Will"] as const;
const LAST_NAMES = ["Alvarez", "Anderson", "Baker", "Bennett", "Brooks", "Castillo", "Chavez", "Clark", "Collins", "Cruz", "Delgado",
  "Diaz", "Edwards", "Evans", "Flores", "Foster", "Garcia", "Gomez", "Gonzalez", "Gray", "Hall", "Harris", "Hernandez", "Hughes",
  "Jackson", "Jensen", "Kim", "Lee", "Lopez", "Martin", "Martinez", "Medina", "Miller", "Mitchell", "Moore", "Morales", "Nelson",
  "Nguyen", "Ortiz", "Parker", "Perez", "Ramirez", "Reed", "Reyes", "Rivera", "Roberts", "Rodriguez", "Ruiz", "Sanchez", "Scott",
  "Silva", "Stewart", "Thompson", "Torres", "Turner", "Vargas", "Walker", "Ward", "Wright", "Young"] as const;

/** FNV-1a: a small stable hash, so the same account number gets the same contact on every run and machine. */
export function stableHash(value: string, salt = 0): number {
  let hash = (0x811c9dc5 ^ salt) >>> 0;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // FNV-1a leaves the low bits of short numeric strings poorly mixed, so `hash % n` repeats; MurmurHash3's finalizer
  // spreads every input bit over the whole word.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35) >>> 0;
  return (hash ^ (hash >>> 16)) >>> 0;
}

function pick<T>(items: readonly T[], hash: number): T {
  const item = items[hash % items.length];
  if (item === undefined) throw new Error("Cannot pick from an empty list");
  return item;
}

export interface GeneratedContact { name: string; phone: string; email: string }

/**
 * A plainly fictional contact for an account the history leaves unnamed. The phone is in 555-0100 to 555-0199, the
 * range reserved for fiction, with the Central Coast's 805 area code, and the email is on the reserved .invalid domain,
 * so nothing generated can reach a real person.
 */
export function generatedContact(accountNumber: string): GeneratedContact {
  // One hash, read in mixed radix, so the first name, middle initial and last name vary independently.
  const hash = stableHash(accountNumber, 1);
  const first = pick(FIRST_NAMES, hash), last = pick(LAST_NAMES, Math.floor(hash / FIRST_NAMES.length));
  const initial = String.fromCharCode(65 + Math.floor(hash / FIRST_NAMES.length / LAST_NAMES.length) % 26);
  const line = String(stableHash(accountNumber, 3) % 100).padStart(2, "0");
  const handle = `${first}.${last}.${accountNumber}`.toLowerCase().replace(/[^a-z0-9.]/g, "");
  return { name: `${first} ${initial}. ${last}`, phone: `805-555-01${line}`, email: `${handle}@example.invalid` };
}

/** One CSV field, quoted when it holds a comma, quote or line break. */
function csvField(value: string | number | null): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A CSV document with a header row, ending in a newline. */
export function writeCsv(header: readonly string[], rows: readonly (readonly (string | number | null)[])[]): string {
  for (const row of rows) if (row.length !== header.length) throw new Error(`A row has ${row.length} fields for ${header.length} columns`);
  return [header, ...rows].map(row => row.map(csvField).join(",")).join("\n") + "\n";
}

/** A TIGER address range as the region's Nominatim holds it: its street, numbers, ZIP and middle point. */
export interface TigerRange {
  street: string;
  start: number;
  end: number;
  step: number;
  zip: string;
  lat: number;
  lng: number;
}

/** TIGER ranges by street name (case ignored), for `tigerZip`. */
export type TigerIndex = ReadonlyMap<string, readonly TigerRange[]>;

/** Reads an export of the region's TIGER ranges (street, startnumber, endnumber, step, postcode, lat, lng). */
export function readTigerRanges(text: string): TigerIndex {
  const table = readCsv(text);
  const column = (name: string) => {
    const index = table.header.indexOf(name);
    if (index < 0) throw new Error(`The TIGER export has no ${name} column`);
    return index;
  };
  const at = { street: column("street"), start: column("startnumber"), end: column("endnumber"), step: column("step"),
    zip: column("postcode"), lat: column("lat"), lng: column("lng") };
  const index = new Map<string, TigerRange[]>();
  for (const row of table.rows) {
    const field = (key: keyof typeof at) => {
      const value = row.values[at[key]];
      if (value === undefined) throw new Error(`TIGER export line ${row.line} is missing ${key}`);
      return value.trim();
    };
    const number = (key: keyof typeof at) => {
      const value = Number(field(key));
      if (!Number.isFinite(value)) throw new Error(`TIGER export line ${row.line} has an invalid ${key}`);
      return value;
    };
    const range: TigerRange = { street: field("street"), start: number("start"), end: number("end"), step: number("step"),
      zip: field("zip"), lat: number("lat"), lng: number("lng") };
    if (!/^\d{5}$/.test(range.zip) || range.step < 1 || range.start > range.end)
      throw new Error(`TIGER export line ${row.line} is not a valid range`);
    const key = range.street.toLowerCase(), known = index.get(key);
    if (known === undefined) index.set(key, [range]); else known.push(range);
  }
  return index;
}

/** Ranges farther than this from the house are another street of the same name. */
const TIGER_NEAR_MI = 2;

/**
 * The ZIP TIGER gives a house that Nominatim found without one: the ranges of that street name near the house that hold
 * its number (on its side of the street). Null unless at least one does and all of them agree, so a ZIP is never
 * picked between two.
 */
export function tigerZip(index: TigerIndex, street: string, houseNumber: string, lat: number, lng: number): string | null {
  if (!/^\d+$/.test(houseNumber)) return null;
  const number = Number(houseNumber);
  const zips = new Set((index.get(street.toLowerCase()) ?? [])
    .filter(range => number >= range.start && number <= range.end && (number - range.start) % range.step === 0)
    .filter(range => haversineMiles(lat, lng, range.lat, range.lng) <= TIGER_NEAR_MI)
    .map(range => range.zip));
  return zips.size === 1 ? [...zips][0] ?? null : null;
}

/**
 * The ZIP to keep when OpenStreetMap and the Census disagree about a house. A house's addr:postcode in OpenStreetMap
 * is typed by hand (Templeton houses tagged 92465 for 93465, for instance), while a TIGER range's ZIP comes from the
 * Census, so a TIGER range that holds the house wins; without one, OpenStreetMap's ZIP stands.
 */
export function reconcileZip(osmZip: string, censusZip: string | null): { zip: string; replaced: string | null } {
  return censusZip === null || censusZip === osmZip ? { zip: osmZip, replaced: null } : { zip: censusZip, replaced: osmZip };
}
