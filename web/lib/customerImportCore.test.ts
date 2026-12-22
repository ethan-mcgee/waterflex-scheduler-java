import assert from "node:assert/strict";
import test from "node:test";
import { columnsOf, CUSTOMER_KINDS, IMPORT_KINDS, parseCustomerData, readDay } from "./customerImportCore";

test("an invoice is read with exact money, and what the file leaves out stays missing", () => {
  const { rows, problems } = parseCustomerData("invoices", "Account_Number,invoice_number,status,date,total,open_amount,tax\n406,12345678,Open,11/17/2026,\"$1,234.50\",34.99,\n");
  assert.deepEqual(problems, []);
  const row = rows[0]?.row;
  assert.deepEqual([row?.accountNumber, row?.externalId, row?.total, row?.openAmount], ["406", "12345678", "1234.50", "34.99"]);
  assert.equal(row?.invoiceDate.toISOString(), "2026-11-17T00:00:00.000Z");
  // Blank, and not a column of the file at all: both are missing, never zero.
  assert.equal(row?.tax, null);
  assert.equal(row?.freight, null);
});

test("every missing column is named at once", () => {
  assert.throws(() => parseCustomerData("invoices", "account_number,total\n406,1\n"), /missing the columns invoice_number, status, invoice_date or date/);
});

test("a row that cannot be read is reported with its line and every reason, and the others are kept", () => {
  const { rows, problems } = parseCustomerData("transactions", ["account_number,transaction_id,date,description,total,billed", "406,1,2026-02-30,Water,5.00,yes", "406,2,2026-02-03,,five,maybe",
    "406,3,2026-02-03,Water,5.00,N", "406,3,2026-02-04,Water again,6.00,Y"].join("\n"));
  assert.deepEqual(rows.map(({ line, row }) => [line, row.externalId, row.billed]), [[4, "3", false]]);
  assert.deepEqual(problems.map(problem => problem.line), [2, 3, 5]);
  assert.match(problems[0]?.message ?? "", /transaction_date must be a date/);
  assert.match(problems[1]?.message ?? "", /description is blank; total must be an amount of money; billed must be yes or no/);
  assert.match(problems[2]?.message ?? "", /3 appears more than once/);
});

test("lines of one invoice may be alike, as their order tells them apart", () => {
  const { rows, problems } = parseCustomerData("invoice-lines", "invoice_number,description,shipped\n1,Water,8\n1,Water,8\n");
  assert.deepEqual([rows.length, problems.length], [2, 0]);
});

test("only the last four digits of a tax ID are ever kept", () => {
  const read = (id: string) => parseCustomerData("billing", `account_number,tax_id\n406,${id}\n`);
  const { rows } = read("123-45-6789");
  assert.equal(rows[0]?.row.taxIdLastFour, "6789");
  assert.ok(!JSON.stringify(rows).includes("12345"));
  // A problem names the column, never the value.
  assert.deepEqual(read("12A").problems, [{ line: 2, message: "tax_id must be a tax ID with at least four digits" }]);
});

test("choices are read however they are cased and spaced", () => {
  const { rows, problems } = parseCustomerData("services", "account_number,service_number,type,interest_rate\n406,1,Delivery & Rental,4.5%\n406,2,contract,\n406,3,Loan,\n");
  assert.deepEqual(rows.map(({ row }) => [row.type, row.interestRate]), [["DELIVERY_RENTAL", "4.5"], ["CONTRACT", null]]);
  assert.equal(problems.length, 1);
});

test("a day is a real calendar day with a four-digit year", () => {
  assert.equal(readDay("2/9/2026")?.toISOString(), "2026-02-09T00:00:00.000Z");
  for (const written of ["2/9/26", "2026-13-01", "13/01/2026", "2026-02-29", "today"]) assert.equal(readDay(written), undefined, written);
});

test("the list of kinds has every kind, and no two columns of a kind share a spelling", () => {
  assert.deepEqual([...IMPORT_KINDS].sort(), Object.keys(CUSTOMER_KINDS).sort());
  for (const kind of IMPORT_KINDS) {
    const names = columnsOf(kind).flatMap(column => [...column.names]);
    assert.equal(new Set(names).size, names.length, kind);
  }
});
