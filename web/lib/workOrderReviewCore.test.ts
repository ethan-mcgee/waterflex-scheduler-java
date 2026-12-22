import { test } from "node:test";
import assert from "node:assert/strict";
import { archiveFilter, archiveQuery, blankCharge, chargeAmounts, clockMinutes, clockText, dueAfterVisit, EMPTY_REVIEW, emptyCharge, emptyEquipment, pageCount, pageNumber, parsePrice, priceText, quantityText, reviewProblem, stepProblem, storedDraft, type ReviewDraft } from "./workOrderReviewCore";

const draft = (changed: Partial<ReviewDraft>): ReviewDraft => ({ ...EMPTY_REVIEW, resultCodes: ["FIX"], ...changed });

test("the repair step needs a result code, and both times in order or neither", () => {
  assert.equal(stepProblem("repair", EMPTY_REVIEW), "Choose at least one result code.");
  assert.equal(stepProblem("repair", draft({})), null, "The times may be left out");
  assert.equal(stepProblem("repair", draft({ start: "09:00" })), "Give both the start and the end time, or leave both empty.");
  assert.equal(stepProblem("repair", draft({ end: "09:00" })), "Give both the start and the end time, or leave both empty.");
  assert.equal(stepProblem("repair", draft({ start: "09:00", end: "09:00" })), "The end time must be after the start time.");
  assert.equal(stepProblem("repair", draft({ start: "9 am", end: "10:00" })), "The end time must be after the start time.");
  assert.equal(stepProblem("repair", draft({ start: "09:00", end: "10:15" })), null);
  assert.equal(stepProblem("repair", draft({ resultCodes: ["FIX", "", "FIX"] })), "Choose each result code once.");
  assert.equal(stepProblem("repair", draft({ resultCodes: ["FIX", "", "PART"] })), null);
});

test("equipment needs a description, and its price, when given, must be an amount", () => {
  const row = (changed: object) => draft({ equipment: [{ ...emptyEquipment(), ...changed }] });
  assert.equal(stepProblem("equipment", row({})), null, "A row left empty is not equipment");
  assert.equal(stepProblem("equipment", row({ condition: "Good" })), "Choose the equipment, or describe it.");
  assert.equal(stepProblem("equipment", row({ description: "Softener" })), null);
  assert.equal(stepProblem("equipment", row({ description: "Softener", price: "-5" })), "Enter the equipment's price as an amount, such as 249.00.");
  assert.equal(stepProblem("equipment", row({ description: "Softener", price: "$249.00" })), null);
  assert.equal(parsePrice("0"), 0);
  assert.equal(parsePrice("about 5"), null);
});

test("each charge needs a product, a quantity and a price; a visit may have no charge", () => {
  const row = (changed: object) => draft({ charges: [{ ...emptyCharge(), ...changed }] });
  assert.equal(stepProblem("charges", draft({})), null);
  assert.equal(stepProblem("charges", row({})), null);
  assert.equal(blankCharge(emptyCharge()), true);
  assert.equal(stepProblem("charges", row({ quantity: "1" })), "Choose a product for each charge.");
  assert.equal(stepProblem("charges", row({ description: "Filter", quantity: "0" })), "Enter a quantity above zero for each charge.");
  assert.equal(stepProblem("charges", row({ description: "Filter", quantity: "2" })), "Enter a unit price for each charge, such as 6.97.");
  assert.equal(stepProblem("charges", row({ description: "Filter", quantity: "2", unitPrice: "6.97" })), null);
});

test("a charge comes to nothing until it is whole, and its tax is unknown unless it is tax free", () => {
  assert.equal(chargeAmounts({ quantity: "2", unitPrice: "" }, false), null);
  assert.deepEqual(chargeAmounts({ quantity: "2", unitPrice: "6.97" }, false), { extended: 1394, tax: null, total: null });
  assert.deepEqual(chargeAmounts({ quantity: "2", unitPrice: "6.97" }, true), { extended: 1394, tax: 0, total: 1394 });
});

test("a save names the other step that still has a problem", () => {
  const charges = [{ ...emptyCharge(), quantity: "1" }];
  assert.equal(reviewProblem(draft({ charges }), "charges"), "Choose a product for each charge.");
  assert.equal(reviewProblem(draft({ charges }), "repair"), "Transaction Update: Choose a product for each charge.");
  assert.equal(reviewProblem(draft({}), "repair"), null);
});

test("a stored draft drops empty rows and writes each number one way, and storing it again changes nothing", () => {
  const stored = storedDraft(draft({ resultCodes: ["", "FIX", ""], notes: "  Done  ", equipment: [emptyEquipment(), { ...emptyEquipment(), description: " Softener ", price: "$1,249" }],
    charges: [emptyCharge(), { ...emptyCharge(), description: "Filter", quantity: "2.50", unitPrice: "0.0870" }] }));
  assert.deepEqual(stored, { start: "", end: "", resultCodes: ["FIX"], notes: "Done", equipment: [{ ...emptyEquipment(), description: "Softener", price: "1249.00" }],
    charges: [{ ...emptyCharge(), description: "Filter", quantity: "2.5", unitPrice: "0.087" }] });
  assert.deepEqual(storedDraft(stored), stored);
  assert.deepEqual(storedDraft(EMPTY_REVIEW), EMPTY_REVIEW);
  // As the database's decimals are written.
  assert.deepEqual([quantityText("2.00"), quantityText("2.50"), quantityText("10.00"), priceText("6.9700"), priceText("5.0000"), priceText("0.1000"), priceText("0.0875")], ["2", "2.5", "10", "6.97", "5.00", "0.10", "0.0875"]);
});

test("a time of day reads and writes as a time field holds it", () => {
  assert.equal(clockMinutes("00:00"), 0);
  assert.equal(clockMinutes("23:59"), 1439);
  for (const text of ["", "24:00", "9:00", "09:60"]) assert.equal(clockMinutes(text), null, text);
  assert.equal(clockText(570), "09:30");
});

test("a visit moves a series forward, never back", () => {
  const series = { intervalUnit: "MONTH" as const, intervalCount: 3, startDate: "2026-12-01", lastVisitDate: null };
  assert.equal(dueAfterVisit(series, "2026-12-18"), "2027-03-18");
  assert.equal(dueAfterVisit({ ...series, lastVisitDate: "2026-09-01" }, "2026-12-18"), "2027-03-18");
  assert.equal(dueAfterVisit({ ...series, lastVisitDate: "2026-12-18" }, "2026-12-18"), null);
  assert.equal(dueAfterVisit({ ...series, lastVisitDate: "2026-12-20" }, "2026-12-18"), null);
});

test("the archive's filter survives its address, and what an address cannot hold is left open", () => {
  const read = (query: string) => { const params = new URLSearchParams(query); return (name: string) => params.get(name) ?? undefined; };
  const filter = { technician: "tech 1", type: "Rental & Sale", from: "2026-12-01", to: "2026-12-31" };
  assert.deepEqual(archiveFilter(read(archiveQuery(filter, 3))), filter);
  assert.equal(pageNumber(read(archiveQuery(filter, 3))), 3);
  assert.equal(archiveQuery({ technician: null, type: null, from: null, to: null }), "");
  assert.deepEqual(archiveFilter(read("from=2026-02-30&to=yesterday&technician=%20")), { technician: null, type: null, from: null, to: null });
  for (const page of ["0", "-1", "two", "1.5", ""]) assert.equal(pageNumber(read(`page=${page}`)), 1, page);
  assert.deepEqual([pageCount(0), pageCount(50), pageCount(51)], [1, 1, 2]);
});
