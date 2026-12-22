import { test } from "node:test";
import assert from "node:assert/strict";
import { accountNumberOf, customerHref, customerMenu, openAccountNumber } from "./customerSections";

test("a customer's addresses hold any account number, and read back the same", () => {
  for (const number of ["406", "DEMO-1001", "12/7", "A B&C", "100%"]) {
    const href = customerHref(number, "work-orders", 10001);
    assert.equal(href.split("/").length, 5, `${number} stays one part of the address: ${href}`);
    assert.equal(openAccountNumber(href), number);
  }
  assert.equal(customerHref("406"), "/customers/406");
  assert.equal(customerHref("406", "map"), "/customers/406/map");
});

test("the search page and other sections have no open customer, and a broken address names none", () => {
  assert.equal(openAccountNumber("/customers"), null);
  assert.equal(openAccountNumber("/customers/"), null);
  assert.equal(openAccountNumber("/customers-old/406"), null);
  assert.equal(openAccountNumber("/work-orders/schedule"), null);
  assert.equal(openAccountNumber(null), null);
  assert.equal(accountNumberOf("%E0%A4%A"), null);
  assert.equal(accountNumberOf("%20"), null);
});

test("the menu marks the page a path is on, and a work order belongs to Work Orders", () => {
  const on = (path: string) => customerMenu("406", path).current?.label ?? null;
  assert.equal(on("/customers/406"), "Customer Board");
  assert.equal(on("/customers/406/work-orders"), "Work Orders");
  assert.equal(on("/customers/406/work-orders/10001"), "Work Orders");
  assert.equal(on("/customers/406/tasks"), "Tasks & Activities");
  assert.equal(on("/customers/406/unknown"), null);
  const hrefs = customerMenu("406", "/customers/406").links.map(link => link.href);
  assert.equal(new Set(hrefs).size, hrefs.length);
});
