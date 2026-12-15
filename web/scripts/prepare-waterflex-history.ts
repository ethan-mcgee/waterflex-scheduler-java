// Turns a dealer's WaterFlex work order history (wohistory.csv) into the files the portal's importers read:
//   accounts.csv      one row per account, with a generated (fictional) name, phone and email, for import-accounts.ts
//   reason-codes.csv  the dealer's codes with their usual minutes and how often each led a visit, for import-reason-codes.ts
//   problems.txt      every row, account or code left out, and why
// The history has no ZIP codes, which an account needs. Each one is looked up in the region's own Nominatim: the house
// at the account's coordinates, or, for an account with none, its street address. Nominatim gives no ZIP for a house
// that OpenStreetMap has without one, so with --tiger (an export of the Nominatim's TIGER ranges, as the README's
// "Second client" section shows) such a house takes the ZIP of the TIGER range on its street that holds its number. An
// account whose ZIP cannot be established (or is not in the account's state) is left out and listed, never given a
// guessed ZIP. With --tiger, a ZIP OpenStreetMap gives is also checked against the TIGER range holding the same house,
// and the Census ZIP wins where they differ; problems.txt lists each, and each kept ZIP no Census range uses. Lookups are cached in the output folder, so a
// rerun asks only for what is missing or not yet checked.
//   npx tsx scripts/prepare-waterflex-history.ts --history <wohistory.csv> --out <folder> --nominatim <url> [--tiger <csv>]
// The output holds customer addresses: write it under the gitignored .scratch/ and never commit it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { generatedContact, readHistory, readTigerRanges, reconcileZip, tigerZip, writeCsv, type HistoryAccount, type TigerIndex } from "../lib/waterflexHistoryCore";
import { stateForZip } from "../lib/usPostalState";
import type { ImportProblem } from "../lib/waterflexImportCore";

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
}

const lookedUp = z.object({ lat: z.coerce.number().finite().optional(), lon: z.coerce.number().finite().optional(),
  address: z.object({ postcode: z.string().trim().min(1).optional(), house_number: z.string().trim().min(1).optional(),
    road: z.string().trim().min(1).optional() }).optional() });
const HOW = ["REVERSE", "SEARCH", "TIGER", "NONE"] as const;
// `replaced` is the OpenStreetMap ZIP a TIGER range overruled; `checked` marks a pin or address ZIP compared with TIGER.
const cacheFile = z.record(z.string(), z.object({ zip: z.string().nullable(), how: z.enum(HOW), replaced: z.string().optional(),
  checked: z.literal(true).optional() }));
type Cached = z.infer<typeof cacheFile>[string];

/** The five-digit ZIP of a Nominatim answer, or null when it has none. */
function zipOf(raw: unknown): string | null {
  const parsed = lookedUp.safeParse(raw);
  if (!parsed.success) return null;
  const match = /^(\d{5})(?:-\d{4})?$/.exec(parsed.data.address?.postcode ?? "");
  return match?.[1] ?? null;
}

async function getJson(url: URL): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "WaterFlex local history import" } });
      if (!response.ok) throw new Error(`Nominatim answered ${response.status} for ${url.pathname}`);
      return await response.json() as unknown;
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * attempt));
    }
  }
}

/** The ZIP of the TIGER range holding a house Nominatim found without one, or null. */
function tigerZipOf(tiger: TigerIndex | null, raw: unknown): string | null {
  const parsed = lookedUp.safeParse(raw);
  if (tiger === null || !parsed.success) return null;
  const { lat, lon, address } = parsed.data;
  if (lat === undefined || lon === undefined || address?.road === undefined || address.house_number === undefined) return null;
  return tigerZip(tiger, address.road, address.house_number, lat, lon);
}

/** An OpenStreetMap ZIP, overruled by the TIGER range holding the same house where they differ. */
function found(osmZip: string, how: "REVERSE" | "SEARCH", censusZip: string | null, checked: boolean): Cached {
  const { zip, replaced } = reconcileZip(osmZip, censusZip);
  return { zip, how: replaced === null ? how : "TIGER", ...(replaced === null ? {} : { replaced }), ...(checked ? { checked: true as const } : {}) };
}

/** The house at the account's pin, else the account's street address; only a house-level search answer counts. */
async function lookUpZip(nominatim: string, tiger: TigerIndex | null, account: HistoryAccount): Promise<Cached> {
  let atPin: string | null = null;
  if (account.lat !== null && account.lng !== null) {
    const reverse = new URL("/reverse", nominatim);
    for (const [key, value] of Object.entries({ lat: String(account.lat), lon: String(account.lng), format: "jsonv2", addressdetails: "1", zoom: "18" }))
      reverse.searchParams.set(key, value);
    const answer = await getJson(reverse);
    atPin = tigerZipOf(tiger, answer);
    const zip = zipOf(answer);
    if (zip !== null) return found(zip, "REVERSE", atPin, tiger !== null);
  }
  // The local Nominatim stores no state, so a search naming one never matches; the ZIP found is checked against the
  // account's state afterwards instead.
  const search = new URL("/search", nominatim);
  for (const [key, value] of Object.entries({ street: account.line1, city: account.city, country: "United States",
    format: "jsonv2", addressdetails: "1", limit: "1" })) search.searchParams.set(key, value);
  const results = z.array(z.unknown()).safeParse(await getJson(search));
  const first = results.success ? results.data[0] : undefined;
  const house = lookedUp.safeParse(first);
  if (first !== undefined && house.success && house.data.address?.house_number !== undefined) {
    const zip = zipOf(first);
    if (zip !== null) return found(zip, "SEARCH", tigerZipOf(tiger, first), tiger !== null);
  }
  // TIGER last: the house at the pin, else the house the address search found.
  const tigerZip = atPin ?? (first !== undefined && house.success && house.data.address?.house_number !== undefined ? tigerZipOf(tiger, first) : null);
  return tigerZip === null ? { zip: null, how: "NONE" } : { zip: tigerZip, how: "TIGER" };
}

async function main() {
  const args = process.argv.slice(2);
  const history = option(args, "--history"), out = option(args, "--out"), nominatim = option(args, "--nominatim");
  const tigerPath = option(args, "--tiger");
  if (history === undefined || out === undefined || nominatim === undefined)
    throw new Error("Usage: --history <wohistory.csv> --out <folder> --nominatim <url> [--tiger <csv>]");
  const tiger = tigerPath === undefined ? null : readTigerRanges(readFileSync(tigerPath, "utf8"));
  mkdirSync(out, { recursive: true });
  const { accounts, reasonCodes, problems } = readHistory(readFileSync(history, "utf8"));
  const cachePath = join(out, "zip-cache.json");
  const cache = existsSync(cachePath) ? cacheFile.parse(JSON.parse(readFileSync(cachePath, "utf8"))) : {};
  // With TIGER ranges, accounts an earlier run found no ZIP for, or whose ZIP it did not check, are looked up again.
  const pending = accounts.filter(account => {
    const cached = cache[account.accountNumber];
    return cached === undefined || (tiger !== null && (cached.how === "NONE" || ((cached.how === "REVERSE" || cached.how === "SEARCH") && cached.checked !== true)));
  });
  console.log(`${accounts.length} accounts and ${reasonCodes.length} reason codes read; ${pending.length} ZIP lookups to make.`);
  let next = 0, done = 0;
  const save = () => writeFileSync(cachePath, JSON.stringify(cache));
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let account = pending[next++]; account !== undefined; account = pending[next++]) {
      cache[account.accountNumber] = await lookUpZip(nominatim, tiger, account);
      if (++done % 250 === 0) { save(); console.log(`  ${done} of ${pending.length}`); }
    }
  }));
  save();

  const left: ImportProblem[] = [...problems], rows: (string | number | null)[][] = [];
  const how = { REVERSE: 0, SEARCH: 0, TIGER: 0 };
  let corrected = 0, unconfirmed = 0;
  // ZIPs the region's Census ranges use. One they never use may be a typo in OpenStreetMap (93548 for 93458) or a real
  // ZIP TIGER lacks (93457), so the account is kept and listed for review rather than dropped.
  const censusZips = tiger === null ? null : new Set([...tiger.values()].flatMap(ranges => ranges.map(range => range.zip)));
  for (const account of accounts) {
    const found = cache[account.accountNumber];
    if (found === undefined) throw new Error(`Account ${account.accountNumber} was not looked up`);
    if (found.zip === null) { left.push({ line: 0, message: `Account ${account.accountNumber} (${account.line1}, ${account.city}): no ZIP found; left out` }); continue; }
    if (stateForZip(found.zip) !== account.state) {
      left.push({ line: 0, message: `Account ${account.accountNumber} (${account.line1}, ${account.city}): ZIP ${found.zip} is not in ${account.state}; left out` });
      continue;
    }
    if (found.how !== "NONE") how[found.how]++;
    if (found.replaced !== undefined) {
      corrected++;
      left.push({ line: 0, message: `Account ${account.accountNumber} (${account.line1}, ${account.city}): OpenStreetMap gives ZIP ${found.replaced}, the Census TIGER range ${found.zip}; ${found.zip} used` });
    } else if (censusZips !== null && !censusZips.has(found.zip)) {
      unconfirmed++;
      left.push({ line: 0, message: `Account ${account.accountNumber} (${account.line1}, ${account.city}): ZIP ${found.zip} is used by no Census range in the region; kept, check it` });
    }
    const contact = generatedContact(account.accountNumber);
    rows.push([account.accountNumber, null, account.line1, account.city, account.state, found.zip, account.lat, account.lng,
      contact.name, contact.phone, contact.email]);
  }
  writeFileSync(join(out, "accounts.csv"), writeCsv(["account_number", "house_number", "street", "city", "state", "postal_code",
    "lattitude", "longitude", "name", "phone", "email"], rows));
  writeFileSync(join(out, "reason-codes.csv"), writeCsv(["code", "label", "minutes", "history_count"],
    reasonCodes.map(code => [code.code, code.label, code.minutes, code.historyCount])));
  writeFileSync(join(out, "problems.txt"), left.map(problem => problem.line > 0 ? `line ${problem.line}: ${problem.message}` : problem.message).join("\n") + "\n");
  const located = rows.filter(row => row[6] !== null).length;
  console.log(`Wrote ${rows.length} accounts (${located} with coordinates; ZIP by pin ${how.REVERSE}, by address ${how.SEARCH}, from TIGER ${how.TIGER}), `
    + `${reasonCodes.length} reason codes, and ${left.length} problems (${corrected} ZIPs corrected to the Census's, ${unconfirmed} kept unconfirmed) to ${out}.`);
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
