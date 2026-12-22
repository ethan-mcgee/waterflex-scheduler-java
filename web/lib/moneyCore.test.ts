import assert from "node:assert/strict";
import test from "node:test";
import { centsToDecimal, money, parseCents, parseUnitPrice, plainDecimal, storedCents, unitPrice } from "./moneyCore";

/** A stored decimal, as the database client gives one. */
const stored = (value: number) => ({ toFixed: (places: number) => value.toFixed(places) });

test("amounts are read to the cent, however they are written", () => {
  for (const [text, cents] of [["34.99", 3499], ["$1,234.50", 123450], ["-5", -500], ["(12.00)", -1200], [" 0.1 ", 10], ["6.9700", 697], ["-0", 0], ["9999999999.99", 999999999999]] as const)
    assert.equal(parseCents(text), cents, text);
  assert.ok(Object.is(parseCents("-0"), 0));
});

test("what is not an amount of whole cents is refused, never rounded or taken as zero", () => {
  for (const text of ["", "abc", "1.005", "1,23.00", "12,34", "(-5)", "1e3", "--5", "$", "10000000000"]) assert.equal(parseCents(text), null, text);
});

test("cents go to the database exactly and come back", () => {
  for (const [cents, decimal] of [[0, "0.00"], [5, "0.05"], [-1234, "-12.34"], [123450, "1234.50"]] as const) {
    assert.equal(centsToDecimal(cents), decimal);
    assert.equal(parseCents(decimal), cents);
  }
  assert.throws(() => centsToDecimal(1.5), /whole cents/);
  assert.equal(storedCents(null), null);
  assert.equal(storedCents(stored(80)), 8000);
});

test("money and prices are shown with their sign, commas and no needless decimals", () => {
  assert.equal(money(123456789), "$1,234,567.89");
  assert.equal(money(-500), "-$5.00");
  assert.equal(money(0), "$0.00");
  assert.equal(parseUnitPrice("$6.7089"), "6.7089");
  assert.equal(parseUnitPrice("6.97005"), null);
  assert.equal(parseUnitPrice("7"), "7.00");
  assert.deepEqual([6.97, 0.0875, 1234, 6.705].map(value => unitPrice(stored(value))), ["$6.97", "$0.0875", "$1,234.00", "$6.705"]);
  assert.deepEqual([8, 1.5, 0, 100].map(value => plainDecimal(stored(value))), ["8", "1.5", "0", "100"]);
});
