import { test } from "node:test";
import assert from "node:assert/strict";
import { generatedContact, normalizeCity, readHistory, readTigerRanges, reconcileZip, stableHash, tigerZip, writeCsv } from "./waterflexHistoryCore";
import { readCsv } from "./waterflexImportCore";

const HEADER = "account_number,house_number,street,city,state,lattitude,longitude,repair_req_date,complaint_1_c,cmpl_1_desc,"
  + "complaint_2_c,cmpl_2_desc,complaint_3_c,cmpl_3_desc,sched_fix_date,sched_duration";
const visit = (fields: { account: string; house?: string; street?: string; city?: string; lat?: string; lng?: string;
  codes?: Array<[string, string]>; minutes?: string }) => {
  const codes = fields.codes ?? [];
  const complaint = (index: number) => [codes[index]?.[0] ?? "", codes[index]?.[1] ?? ""];
  return [fields.account, fields.house ?? "100", fields.street ?? "MAIN ST", fields.city ?? "PASO ROBLES", "CA", fields.lat ?? "35.62",
    fields.lng ?? "-120.69", "2025-01-02", ...complaint(0), ...complaint(1), ...complaint(2), "2025-01-03", fields.minutes ?? "60"].join(",");
};
const history = (...rows: string[]) => [HEADER, ...rows].join("\n");

test("each account is read once, from its first visit, with the city spelled as the USPS does", () => {
  const { accounts, problems } = readHistory(history(
    visit({ account: "999901", house: "12", street: " OAK   LN ", city: "SN LUIS OBISP", codes: [["R15", "RO - CHANGE FILTER"]] }),
    visit({ account: "999901", house: "99", street: "OTHER ST", codes: [["R15", "RO - CHANGE FILTER"]] }),
    visit({ account: "900002", city: "paso robeles", lat: "0", lng: "0", codes: [["X01", "OTHER - SALES CALL"]] }),
    visit({ account: "900003", lat: "", lng: "", codes: [["X01", "OTHER - SALES CALL"]] }),
  ));
  assert.deepEqual(problems, []);
  assert.deepEqual(accounts, [
    { accountNumber: "999901", line1: "12 OAK LN", city: "SAN LUIS OBISPO", state: "CA", lat: 35.62, lng: -120.69, visits: 2 },
    { accountNumber: "900002", line1: "100 MAIN ST", city: "PASO ROBLES", state: "CA", lat: null, lng: null, visits: 1 },
    { accountNumber: "900003", line1: "100 MAIN ST", city: "PASO ROBLES", state: "CA", lat: null, lng: null, visits: 1 },
  ]);
});

test("rows that cannot be read are reported, not guessed", () => {
  const { accounts, problems } = readHistory(history(
    visit({ account: "", codes: [["X01", "SALES"]] }),
    visit({ account: "900004", lat: "35.6", lng: "", codes: [["X01", "SALES"]] }),
    visit({ account: "900005", lat: "north", lng: "-120.6", codes: [["X01", "SALES"]] }),
  ));
  assert.deepEqual(accounts, []);
  assert.deepEqual(problems.map(problem => problem.line), [2, 3, 4]);
  assert.match(problems[1]?.message ?? "", /900004 has coordinates that cannot be read/);
  assert.throws(() => readHistory("account_number,city\n1,PASO ROBLES"), /missing the columns/);
});

test("a reason code takes its most used label and duration, and counts the visits it came first on", () => {
  const { reasonCodes, problems } = readHistory(history(
    visit({ account: "1", codes: [["P11", "PE - INSTALL"], ["R15", "RO - CHANGE FILTER"]], minutes: "120" }),
    visit({ account: "2", codes: [["P11", "PE - INSTALL"]], minutes: "120" }),
    visit({ account: "3", codes: [["P11", "PE INSTALL"]], minutes: "90" }),
    visit({ account: "4", codes: [["R15", "RO - CHANGE FILTER"]], minutes: "60" }),
    visit({ account: "5", codes: [["r15", "RO CHANGE FLTR"], ["R15", "RO - CHANGE FILTER"]], minutes: "60" }),
    // Seen only second: counted 0 times first, its minutes from the visits it was on.
    visit({ account: "6", codes: [["X01", "OTHER - SALES CALL"], ["S11", "SOFTENER INSTALL"]], minutes: "180" }),
    // A code with no duration anywhere is left out, not given minutes.
    visit({ account: "7", codes: [["B01", "BOTTLED WATER"]], minutes: "" }),
  ));
  assert.deepEqual(reasonCodes, [
    { code: "P11", label: "PE - INSTALL", minutes: 120, historyCount: 3 },
    { code: "R15", label: "RO - CHANGE FILTER", minutes: 60, historyCount: 2 },
    { code: "S11", label: "SOFTENER INSTALL", minutes: 180, historyCount: 0 },
    { code: "X01", label: "OTHER - SALES CALL", minutes: 180, historyCount: 1 },
  ]);
  assert.deepEqual(problems.map(problem => problem.message), ["Reason code B01 has no scheduled duration in the history; it is left out"]);
});

test("city fixes only touch the known mistypes", () => {
  assert.equal(normalizeCity(" slo "), "SAN LUIS OBISPO");
  assert.equal(normalizeCity("Santa  Maria"), "SANTA MARIA");
  assert.equal(normalizeCity("TANGLEWOOD"), "TANGLEWOOD");
});

test("a generated contact is fictional and the same on every run", () => {
  const contact = generatedContact("999902");
  assert.deepEqual(generatedContact("999902"), contact);
  assert.match(contact.name, /^[A-Z][a-z]+ [A-Z]\. [A-Z][a-z]+$/);
  assert.match(contact.phone, /^805-555-01\d\d$/);
  assert.match(contact.email, /^[a-z]+\.[a-z]+\.999902@example\.invalid$/);
  // A name search should find the account, not a crowd: 6,000 accounts nearly all get names of their own.
  const names = new Set(Array.from({ length: 6000 }, (_, index) => generatedContact(String(100000 + index * 137)).name));
  assert.ok(names.size > 5800, `6,000 accounts share only ${names.size} names`);
  assert.notEqual(stableHash("999902", 1), stableHash("999902", 2));
});

test("written CSV reads back as written", () => {
  const text = writeCsv(["account_number", "name", "lattitude"], [["1", "Rosa \"Ro\" Diaz, Jr.", 35.5], ["2", null, null]]);
  const table = readCsv(text);
  assert.deepEqual(table.header, ["account_number", "name", "lattitude"]);
  assert.deepEqual(table.rows.map(row => row.values), [["1", "Rosa \"Ro\" Diaz, Jr.", "35.5"], ["2", "", ""]]);
  assert.throws(() => writeCsv(["a", "b"], [["1"]]), /1 fields for 2 columns/);
});

test("TIGER gives a house its range's ZIP only when the nearby ranges on its side of the street agree", () => {
  const index = readTigerRanges([
    "street,startnumber,endnumber,step,postcode,lat,lng",
    "Quail Hollow Lane,2346,2498,2,93446,35.665,-120.606",
    "Quail Hollow Lane,2347,2499,2,93446,35.665,-120.606",
    // The same name in another town, far away.
    "Quail Hollow Lane,2400,2500,1,93401,35.28,-120.66",
    "Main Street,100,198,2,93454,34.95,-120.43",
    "Main Street,101,199,2,93455,34.95,-120.43",
    "Main Street,100,200,2,93458,34.951,-120.431",
  ].join("\n") + "\n");
  assert.equal(tigerZip(index, "Quail Hollow Lane", "2470", 35.6663, -120.605), "93446", "the far range is not considered");
  assert.equal(tigerZip(index, "quail hollow lane", "2470", 35.6663, -120.605), "93446", "case is ignored");
  assert.equal(tigerZip(index, "Quail Hollow Lane", "2600", 35.6663, -120.605), null, "no range holds the number");
  assert.equal(tigerZip(index, "Main Street", "151", 34.95, -120.43), "93455", "odd numbers use the odd side");
  assert.equal(tigerZip(index, "Main Street", "150", 34.95, -120.43), null, "two nearby ranges disagree");
  assert.equal(tigerZip(index, "Main Street", "150A", 34.95, -120.43), null, "a number with a suffix is not guessed");
  assert.equal(tigerZip(index, "Elm Street", "150", 34.95, -120.43), null);
});

test("a TIGER export with a bad range is refused, not skipped", () => {
  assert.throws(() => readTigerRanges("street,startnumber,endnumber,step,postcode,lat,lng\nA St,10,20,2,9344,1,1\n"), /line 2 is not a valid range/);
  assert.throws(() => readTigerRanges("street,startnumber,endnumber,step,postcode,lat\nA St,10,20,2,93446,1\n"), /no lng column/);
});

test("a Census TIGER ZIP overrules a different OpenStreetMap ZIP for the same house, and only then", () => {
  assert.deepEqual(reconcileZip("92465", "93465"), { zip: "93465", replaced: "92465" });
  assert.deepEqual(reconcileZip("93465", "93465"), { zip: "93465", replaced: null });
  // Without a TIGER range for the house, OpenStreetMap's ZIP stands: no ZIP is guessed.
  assert.deepEqual(reconcileZip("93446", null), { zip: "93446", replaced: null });
});
