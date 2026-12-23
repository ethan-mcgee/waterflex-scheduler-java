import { test } from "node:test";
import assert from "node:assert/strict";
import { customerPlaceKey, foldedAt, parseCustomerPlace, scrolledTo } from "./customerPlaceCore";
import { customerHref } from "./customerSections";

const BOARD = customerHref("406"), BILLING = `${customerHref("406", "billing")}?view=statements`;

test("a stored place reads back, with its query and any account number", () => {
  for (const href of [BOARD, BILLING, customerHref("12/7 #%", "work-orders", 10001)]) {
    const place = { href, scrollY: 412.5, open: { customer: false } };
    assert.deepEqual(parseCustomerPlace(JSON.stringify(place)), place);
  }
});

test("what is not a customer's place is no place, so the Customers icon opens the search", () => {
  for (const raw of [null, "", "null", "{", "[]", JSON.stringify({ href: BOARD }), JSON.stringify({ href: BOARD, scrollY: null, open: {} }),
    JSON.stringify({ href: BOARD, scrollY: -1, open: {} }), JSON.stringify({ href: BOARD, scrollY: 0, open: { customer: "no" } }),
    ...["/customers", "/customers/", "/work-orders/schedule", "https://example.invalid/customers/406", "/customers/%E0%A4%A"].map(href => JSON.stringify({ href, scrollY: 0, open: {} }))])
    assert.equal(parseCustomerPlace(raw), null, String(raw));
});

test("scrolling keeps the page's folds, and another page starts with none", () => {
  const folded = foldedAt(scrolledTo(null, BOARD, 300), BOARD, "customer", false);
  assert.deepEqual(folded, { href: BOARD, scrollY: 300, open: { customer: false } });
  assert.deepEqual(scrolledTo(folded, BOARD, 340), { href: BOARD, scrollY: 340, open: { customer: false } });
  assert.deepEqual(scrolledTo(folded, BILLING, 0), { href: BILLING, scrollY: 0, open: {} });
  assert.equal(scrolledTo(folded, BOARD, -40).scrollY, 0);
});

test("a fold is kept only with its own page's place", () => {
  assert.equal(foldedAt(null, BOARD, "customer", false), null);
  assert.equal(foldedAt(scrolledTo(null, BILLING, 0), BOARD, "customer", false), null);
});

test("each dealership has a place of its own", () => {
  assert.notEqual(customerPlaceKey("a"), customerPlaceKey("b"));
});
