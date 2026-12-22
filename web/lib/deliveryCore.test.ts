import assert from "node:assert/strict";
import test from "node:test";
import { itemAmounts, parseItemPrice, parseQuantity, ticketTotals } from "./deliveryCore";

test("a quantity is above zero with at most two decimals", () => {
  assert.equal(parseQuantity(" 5 "), "5.00");
  assert.equal(parseQuantity("007.5"), "7.50");
  for (const text of ["", "0", "0.00", "-1", "1.234", "five", "100000", "1e3"]) assert.equal(parseQuantity(text), null, text);
});

test("a unit price has at most four decimals and is never negative", () => {
  assert.equal(parseItemPrice("$6.97"), "6.97");
  assert.equal(parseItemPrice("0.0875"), "0.0875");
  assert.equal(parseItemPrice("0"), "0.00");
  assert.equal(parseItemPrice("99,999.9999"), "99999.9999");
  for (const text of ["", "-1", "(1.00)", "100000", "1.23456"]) assert.equal(parseItemPrice(text), null, text);
});

test("an item's amount is exact, with a half cent rounded up", () => {
  assert.equal(itemAmounts("5.00", "6.97", true).extended, 3485);
  assert.equal(itemAmounts("3.00", "0.0050", true).extended, 2);
  assert.equal(itemAmounts("1.00", "0.0049", true).extended, 0);
  // 1.005 is not exact in floating point, where this comes to 100 cents.
  assert.equal(itemAmounts("1.00", "1.0050", true).extended, 101);
  assert.equal(itemAmounts("99999.99", "99999.9999", true).extended, 999_999_899_000);
});

test("the tax on a taxed item is unknown, and so is the total of a ticket with one", () => {
  const free = itemAmounts("1.00", "1.95", true), taxed = itemAmounts("5.00", "6.97", false);
  assert.deepEqual(free, { extended: 195, tax: 0, total: 195 });
  assert.deepEqual(taxed, { extended: 3485, tax: null, total: null });
  assert.deepEqual(ticketTotals([free]), { beforeTax: 195, total: 195 });
  assert.deepEqual(ticketTotals([free, taxed]), { beforeTax: 3680, total: null });
});
