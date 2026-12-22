import assert from "node:assert/strict";
import test from "node:test";
import { required } from "./contracts";
import { planDemoCustomerData } from "./demoCustomerDataCore";
import { parseCents } from "./moneyCore";

const numbers = Array.from({ length: 40 }, (_, index) => `DEMO-${1001 + index}`);
const cents = (value: string | null) => required(value === null ? null : parseCents(value), "amount");
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
/** A first of the month, a day after one, a leap day and an ordinary day. */
const DAYS = ["2026-12-01", "2026-12-02", "2028-02-29", "2026-12-21"];

test("the same day gives the same demo", () => assert.deepEqual(planDemoCustomerData(numbers, "2026-12-21"), planDemoCustomerData(numbers, "2026-12-21")));

test("invoices, balances and ages add up, on any day", () => {
  for (const today of DAYS) {
    const data = planDemoCustomerData(numbers, today);
    for (const invoice of data.invoices) {
      const lines = data["invoice-lines"].filter(line => line.parentId === invoice.externalId);
      assert.ok(lines.length > 0);
      assert.equal(sum(lines.map(line => cents(line.total))), cents(invoice.total));
      assert.equal(cents(invoice.subtotal) + cents(invoice.tax), cents(invoice.total));
    }
    for (const number of numbers.slice(0, -1)) {
      const of = (period: string) => required(data.balances.find(row => row.accountNumber === number && row.period === period), period);
      const last = of("LAST_STATEMENT"), recent = of("CURRENT_TRANSACTIONS"), now = of("CURRENT_BALANCE");
      assert.equal(cents(last.amount) + cents(recent.amount), cents(now.amount), `${today} ${number}`);
      assert.equal(sum(data.invoices.filter(row => row.accountNumber === number).map(row => cents(row.openAmount))), cents(last.amount));
      for (const row of [last, recent, now]) assert.equal(sum([row.days0, row.days31, row.days61, row.days91, row.days121, row.days151].map(cents)), cents(row.amount));
      // Everything charged and paid comes to what is owed.
      assert.equal(sum(data.transactions.filter(row => row.accountNumber === number).map(row => cents(row.total))), cents(now.amount), `${today} ${number} history`);
    }
  }
});

test("the last customer has nothing, and every line belongs to a record", () => {
  const data = planDemoCustomerData(numbers, "2026-12-21");
  assert.ok(!JSON.stringify(data).includes("DEMO-1040"));
  const has = (rows: readonly { externalId: string }[], lines: readonly { parentId: string }[]) => lines.every(line => rows.some(row => row.externalId === line.parentId));
  assert.ok(has(data.invoices, data["invoice-lines"]) && has(data.deliveries, data["delivery-lines"]) && has(data.services, data["service-stops"]) && has(data.prices, data["price-breaks"]));
  for (const rows of [data.invoices, data.deliveries, data.services, data.transactions, data.equipment, data.documents, data.prices, data.deposits]) assert.equal(new Set(rows.map(row => row.externalId)).size, rows.length);
});

test("past deliveries are done but for a few that were missed, and the others are still to come", () => {
  const { deliveries } = planDemoCustomerData(numbers, "2026-12-21");
  const today = new Date("2026-12-21T00:00:00Z");
  assert.ok(deliveries.every(row => row.status === "Scheduled" || row.deliveryDate < today));
  assert.ok(deliveries.some(row => row.status === "Scheduled" && row.deliveryDate < today) && deliveries.some(row => row.deliveryDate > today));
});
