import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { createPrismaClient } from "../lib/portalDatabase";
import { DEFAULT_CLIENT_ID } from "../lib/clients";
import { parseCustomerData, type CustomerKind } from "../lib/customerImportCore";
import { storeCustomerData } from "../lib/customerDataStore";
import { customerHref } from "../lib/customerSections";
import { shortDate } from "../lib/customerWorkOrdersCore";
import { addCalendarDays, todayInTz } from "../lib/date";
import { withDefaultClientClock } from "./clientClockFixture";

// What WaterFlex knows about a customer, from its CSV to the page: billing, invoices, deliveries, services, transactions
// and equipment. A kind that was never imported is told from one this customer has none of, and an open page follows an
// import within five seconds (AGENTS.md, live updates). The tests run in order: the first sees nothing imported.

const prisma = createPrismaClient();
withDefaultClientClock("Customer data");

const run = `${Date.now()}`;
const PUSHED = { timeout: 5_000 };
const SOURCE = "browser-test-data";
const today = todayInTz("America/Chicago");
const inDays = (count: number) => addCalendarDays(today, count);
const MAIN = `D${run}-1`, NONE = `D${run}-2`, NEAR = `D${run}-3`;
const number = (kind: string, index: number) => `${kind}${run}${index}`;
const OPEN = number("I", 1), PAID = number("I", 2), LATE = number("V", 1), NEXT = number("V", 2), DONE = number("V", 3), WATER = number("S", 1), LOAN = number("S", 2), RENTED = number("S", 3);

/** Imports a kind as the script does. Every row must be taken in. */
async function importRows(kind: CustomerKind, header: string, ...rows: string[]) {
  const { rows: parsed, problems } = parseCustomerData(kind, [header, ...rows].join("\n"));
  expect(problems).toEqual([]);
  expect(await storeCustomerData(prisma, { clientId: DEFAULT_CLIENT_ID, source: SOURCE, importedAt: new Date() }, kind, parsed)).toEqual({ stored: rows.length, problems: [] });
}
const open = (page: Page, account: string, path: Parameters<typeof customerHref>[1], query = "") => page.goto(`${customerHref(account, path)}${query}`);
const fact = (page: Page, label: string) => page.locator("dl > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) }).locator("dd");
const cells = (page: Page, row: string) => page.locator(row).getByRole("cell").allInnerTexts();

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  expect(await prisma.customerDataImport.count({ where: { clientId: DEFAULT_CLIENT_ID } }), "the browser schema starts with nothing imported").toBe(0);
  for (const [accountNumber, name, lat] of [[MAIN, `Data Main ${run}`, 41.21], [NONE, `Data None ${run}`, null], [NEAR, `Data Near ${run}`, 41.2105]] as const)
    await prisma.account.create({ data: { clientId: DEFAULT_CLIENT_ID, accountNumber, name, line1: "1 Data St", city: "Omaha", state: "NE", postalCode: "68102", lat, lng: lat === null ? null : -96.01, source: SOURCE, importedAt: new Date() } });
});

test.afterAll(async () => {
  await prisma.account.deleteMany({ where: { clientId: DEFAULT_CLIENT_ID, source: SOURCE } });
  await prisma.customerDataImport.deleteMany({ where: { clientId: DEFAULT_CLIENT_ID } });
  await prisma.$disconnect();
});

test("what was never imported says so on every page, and is never shown as zero", async ({ page }) => {
  for (const [path, name] of [["deliveries", "Deliveries"], ["services", "Services"], ["transactions", "Transactions"], ["equipment", "Equipment records"]] as const) {
    await open(page, MAIN, path);
    await expect(page.getByRole("heading", { name: "Not Imported Yet" })).toBeVisible();
    await expect(page.getByText(`${name} have not been imported for this dealership yet.`)).toBeVisible();
  }
  await open(page, MAIN, "billing");
  for (const name of ["Billing details", "Balances", "Invoices"]) await expect(page.getByText(`${name} have not been imported for this dealership yet.`)).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("$");
  await open(page, MAIN, "map");
  await expect(page.getByText("Not imported for this dealership yet, so it cannot be chosen: Delivery, Rental, Equipment.")).toBeVisible();
  await expect(page.getByLabel("Rental", { exact: true })).toHaveCount(0);
});

test("an open page follows an import, and then tells never imported from none", async ({ page }) => {
  await open(page, MAIN, "billing");
  await expect(page.getByText("Invoices have not been imported for this dealership yet.")).toBeVisible();
  await page.evaluate(() => { Reflect.set(window, "liveTestMark", true); });
  await importRows("invoices", "account_number,invoice_number,status,invoice_date,total,open_amount,subtotal,tax,terms", `${MAIN},${OPEN},Open,${inDays(-10)},1250.50,1250.50,1200.00,50.50,Net 30`, `${MAIN},${PAID},Issued,${inDays(-40)},20.00,,,,`);
  await expect(page.locator(`tr[data-invoice="${OPEN}"]`)).toBeVisible(PUSHED);
  expect(await cells(page, `tr[data-invoice="${OPEN}"]`)).toEqual([OPEN, "Open", shortDate(inDays(-10)), "$1,250.50", "$1,250.50"]);
  // WaterFlex gave no open amount for the other, so none is made up.
  expect(await cells(page, `tr[data-invoice="${PAID}"]`)).toEqual([PAID, "Issued", shortDate(inDays(-40)), "Not given", "$20.00"]);
  expect(await page.evaluate(() => Reflect.get(window, "liveTestMark") === true)).toBe(true);
  await open(page, NONE, "billing");
  await expect(page.getByText("Invoices: this customer has none.")).toBeVisible();
  await expect(page.getByText("Balances have not been imported for this dealership yet.")).toBeVisible();
});

test("billing shows the balances, a notice only where there was one, and the statements", async ({ page }) => {
  await importRows("billing", "account_number,billing_code,pay_by_invoice,last_payment_date,last_payment_amount,notice_date,notice_letter,delinquent_balance,tax_id,delivery_instructions,terms", `${MAIN},Monthly,yes,${inDays(-5)},38.72,${inDays(-3)},60 Days Notice,94.83,12-3456789,Side door,Net 30`, `${NEAR},Monthly,,,,,,,,,`);
  await importRows("balances", "account_number,period,amount,days_0_30,days_31_60", `${MAIN},CURRENT_BALANCE,94.83,0,94.83`);
  await importRows("documents", "account_number,document_id,type,name,document_date", `${MAIN},${number("F", 1)},STATEMENT,November Statement,${inDays(-20)}`);
  await open(page, MAIN, "billing");
  await expect(fact(page, "Last Payment Amount")).toHaveText("$38.72");
  await expect(page.getByRole("region", { name: "Delinquent Notices" })).toContainText("60 Days Notice");
  // A zero WaterFlex gave is a zero; a bucket it left out is not.
  expect(await cells(page, "tr[data-period=CURRENT_BALANCE]")).toEqual(["Current Balance", "$94.83", "$0.00", "$94.83", "Not given", "Not given", "Not given", "Not given"]);
  await page.getByRole("link", { name: "Statements & Documents" }).click();
  await expect(page.getByRole("cell", { name: "November Statement" })).toBeVisible();
  await open(page, NEAR, "billing");
  await expect(fact(page, "Invoice Billing")).toHaveText("Not given");
  await expect(page.getByRole("region", { name: "Delinquent Notices" })).toHaveCount(0);

  // The details page keeps no more of a tax ID than its last four digits.
  await open(page, MAIN, "details");
  await expect(fact(page, "Tax ID Number")).toHaveText("Ends in 6789");
  await expect(page.getByText("Agreed prices have not been imported for this dealership yet.")).toBeVisible();
  await importRows("prices", "account_number,price_id,description,break_type,unit_price", `${MAIN},${number("P", 1)},Bottled Water,CUMULATIVE,`);
  await importRows("price-breaks", "price_id,at_least,up_to,price", `${number("P", 1)},1,4,6.97`, `${number("P", 1)},5,,5.9725`);
  await page.getByText("Cumulative", { exact: true }).click(PUSHED);
  await expect(page.getByRole("region", { name: "Price Overrides" })).toContainText("No limit");
  await expect(page.getByRole("region", { name: "Price Overrides" })).toContainText("$5.9725");
});

test("an invoice opens with its items and totals, steps to the next, and is found by its number", async ({ page }) => {
  await importRows("invoice-lines", "invoice_number,description,shipped,returned,unit_price,extended_price,tax,total", `${OPEN},Softener Salt,3,,8.99,26.97,1.48,28.45`);
  await open(page, MAIN, "billing");
  await page.getByRole("link", { name: OPEN }).click();
  await expect(page.getByRole("heading", { name: `Invoice ${OPEN}`, level: 1 })).toBeVisible();
  await expect(page.getByRole("row", { name: /Softener Salt/ })).toContainText("$28.45");
  await expect(fact(page, "Invoice Total")).toHaveText("$1,250.50");
  await expect(fact(page, "Freight")).toHaveText("Not given");
  await expect(page.getByRole("button", { name: "Email" })).toBeDisabled();
  await page.getByRole("link", { name: `Next invoice, ${PAID}` }).click();
  await expect(page.getByText("This invoice has no items.")).toBeVisible();
  await page.goto(customerHref(NEAR, "billing", OPEN));
  await expect(page.getByRole("heading", { name: "No Such Invoice" })).toBeVisible();

  await page.goto("/customers");
  const search = page.getByRole("combobox", { name: "Search customers" });
  await expect(async () => { await search.fill(""); await search.fill(PAID.toLowerCase()); await expect(page.getByRole("option")).toHaveCount(1, { timeout: 2_000 }); }).toPass();
  await expect(page.getByRole("option").locator("mark")).toHaveText(PAID);
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: `Invoice ${PAID}`, level: 1 })).toBeVisible();
});

test("deliveries say how late or how far off each is, with what was delivered before", async ({ page }) => {
  await importRows("deliveries", "account_number,delivery_number,status,delivery_date,truck,message,invoice_number,total", `${MAIN},${LATE},Scheduled,${inDays(-3)},7,Not home,,38.72`, `${MAIN},${NEXT},Scheduled,${inDays(1)},,,${OPEN},`, `${MAIN},${DONE},Delivered,${inDays(-30)},7,,,38.72`);
  await importRows("delivery-lines", "delivery_number,description,quantity,returned,unit_price,total", `${LATE},Bottled Water,5,,6.97,36.77`, `${DONE},Bottled Water,5,4,6.97,36.77`);
  await open(page, MAIN, "deliveries");
  await expect(page.getByRole("region", { name: "Delivery Instructions" })).toContainText("Side door");
  const late = page.locator(`[data-delivery="${LATE}"]`), next = page.locator(`[data-delivery="${NEXT}"]`);
  await expect(late).toContainText("3 days overdue");
  await expect(late).toContainText("Not home");
  await expect(next).toContainText("in 1 day");
  await expect(next).toContainText("This delivery has no products.");
  await expect(next).toContainText("Total Not given");
  await expect(next.getByRole("link", { name: OPEN })).toBeVisible();
  await expect(page.locator(`[data-past-delivery="${DONE}"]`)).toContainText("5 x Bottled Water");
  await open(page, NONE, "deliveries");
  await expect(page.getByRole("heading", { name: "No Deliveries" })).toBeVisible();
});

test("each service shows what its type has", async ({ page }) => {
  await importRows("services", "account_number,service_number,type,service_code,description,next_date,frequency,payment_amount,interest_rate,termination_reason,termination_date", `${MAIN},${WATER},DELIVERY,BW05,Bottled Water,${inDays(1)},Every 4 Weeks,,,,`,
    `${MAIN},${LOAN},CONTRACT,CS01,Softener,,,45.10,9.9,Paid off,${inDays(-1)}`, `${NEAR},${RENTED},RENTAL,RN01,Cooler Rental,,Monthly,,,,`);
  await importRows("service-stops", "service_number,route,truck,stop", `${WATER},3,7,27`);
  await open(page, MAIN, "services", `?service=${WATER}`);
  await expect(fact(page, "Route & Truck")).toHaveText("Route 3, Truck 7");
  await expect(fact(page, "Stop")).toHaveText("27");
  await expect(page.getByText("Loan Number")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Service Termination" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Past Deliveries" })).toContainText(shortDate(inDays(-30)));
  await expect(page.getByRole("region", { name: "Future Delivery Dates" })).toContainText("Email calendar for future delivery dates?");
  await page.getByRole("navigation", { name: "Services" }).getByRole("link", { name: `Contract Sales #${LOAN}` }).click();
  await expect(fact(page, "Payment Amount")).toHaveText("$45.10");
  await expect(fact(page, "Interest Rate")).toHaveText("9.9%");
  await expect(page.getByRole("region", { name: "Service Termination" })).toContainText("Paid off");
  await expect(page.getByText("Tickets")).toHaveCount(0);
});

test("transactions are narrowed by the address, and exported the same way", async ({ page }) => {
  await importRows("transactions", "account_number,transaction_id,transaction_date,description,total,invoice_number,billed,statement_date", `${MAIN},${number("T", 1)},${inDays(-10)},Bottled Water,36.77,${OPEN},yes,${inDays(-9)}`, `${MAIN},${number("T", 2)},${inDays(-4)},"=Payment, Thank You",-36.77,,,`);
  const rows = page.locator("tr[data-transaction]");
  await open(page, MAIN, "transactions");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("-$36.77");
  await expect(async () => { await page.getByLabel("Transaction Description").selectOption("Bottled Water"); await expect(page).toHaveURL(/description=Bottled/, { timeout: 2_000 }); }).toPass();
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole("link", { name: OPEN })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`transactions-${MAIN}.csv`);
  const lines = readFileSync(await file.path(), "utf8").trim().split("\r\n");
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain("Bottled Water");
  await page.getByRole("button", { name: "Clear Filters" }).click();
  await expect(rows).toHaveCount(2);
  await page.getByLabel("To", { exact: true }).fill(inDays(-5));
  await expect(rows).toHaveCount(1);
  await page.getByLabel("From", { exact: true }).fill(inDays(-1));
  await expect(page.getByText("The first date must not be after the last.")).toBeVisible();
  await expect(rows).toHaveCount(1);
  // A description a spreadsheet would run as a formula leaves as text.
  const all = await page.request.get(`/api/customers/${MAIN}/transactions`);
  expect(all.status()).toBe(200);
  expect(await all.text()).toContain("\"'=Payment, Thank You\"");
  expect((await page.request.get(`/api/customers/D${run}-404/transactions`)).status()).toBe(404);
});

test("equipment is shown as cards or a table, and the map picks neighbors by what they have", async ({ page }) => {
  await importRows("equipment", "account_number,equipment_id,description,serial_number,owner,service_number,installed_date", `${MAIN},${number("E", 1)},Hot and Cold Cooler,DM100,Dealer,${WATER},${inDays(-100)}`);
  await open(page, MAIN, "equipment");
  const item = page.locator(`[data-equipment="${number("E", 1)}"]`);
  await expect(item).toContainText("Owned by Dealer");
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.getByRole("link", { name: "Table" }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(item).toContainText("DM100");
  // The service is named by what it is, and its link still opens that one.
  await item.getByRole("link", { name: "Bottled Water" }).click();
  await expect(page.locator(`[data-service="${WATER}"]`)).toBeVisible();

  await open(page, MAIN, "map");
  const neighbour = page.locator(`[data-neighbour="${NEAR}"]`);
  await expect(async () => { await page.getByLabel("Rental", { exact: true }).check(); await expect(neighbour).toHaveAttribute("data-kind", "RENTAL", { timeout: 2_000 }); }).toPass();
  await page.getByLabel("Rental", { exact: true }).uncheck();
  await page.getByLabel("Delivery", { exact: true }).check();
  await expect(neighbour).toHaveCount(0);
  await expect(page.getByText("No such customer within 1 mile.")).toBeVisible();

  // View All turns on every switch and draws everyone; without one of the kinds it is no longer everyone.
  const kind = (name: string) => page.getByLabel(name, { exact: true });
  await kind("View All").check();
  for (const name of ["Delivery", "Rental", "Equipment", "View All"]) await expect(kind(name)).toBeChecked();
  await expect(neighbour).toHaveCount(1);
  await kind("Rental").uncheck();
  await expect(kind("View All")).not.toBeChecked();
  await expect(kind("Delivery")).toBeChecked();
  await expect(neighbour).toHaveCount(0);
  await kind("View All").check();
  await expect(kind("Rental")).toBeChecked();
  await kind("View All").uncheck();
  for (const name of ["Delivery", "Rental", "Equipment"]) await expect(kind(name)).not.toBeChecked();
  await expect(neighbour).toHaveCount(0);
});

test("the board's cards fill from the same data and follow it", async ({ page }) => {
  await page.goto(customerHref(MAIN));
  const card = (name: string) => page.getByRole("region", { name, exact: true });
  await expect(card("Balances")).toContainText("$94.83");
  await expect(card("Services")).toContainText(`Delivery #${WATER}`);
  await expect(card("Deliveries")).toContainText("3 days overdue");
  await expect(card("Deliveries")).not.toContainText(shortDate(inDays(-30)));
  const heads = (name: string) => card(name).getByRole("columnheader").allTextContents();
  expect(await heads("Balances")).toEqual(["Outstanding", "Current", "Past Due", "Last Statement", "Last Payment Date & Amount"]);
  expect(await heads("Deliveries")).toEqual(["Scheduled", "Truck", "Products"]);
  expect(await heads("Invoices")).toEqual(["Number", "Date", "Amount", "Open", "Status"]);
  await expect(card("Balances")).toContainText(`${shortDate(inDays(-5))} $38.72`);
  // The first product stays on one line, with how many more there are beside it.
  await importRows("delivery-lines", "delivery_number,description,quantity", `${LATE},"Bottled Water, Five Gallon, With a Name Much Too Long for Its Column",5`, `${LATE},Paper Cups,1`, `${LATE},Fuel Surcharge,1`);
  const late = card("Deliveries").getByRole("row").filter({ hasText: "3 days overdue" }).getByRole("cell").last();
  await expect(late).toContainText("+2 more", PUSHED);
  expect(await late.evaluate(cell => { const [name, more] = [...cell.querySelectorAll("span > span, strong")], line = more?.getBoundingClientRect(), box = cell.getBoundingClientRect();
    return name !== undefined && line !== undefined && name.scrollWidth > name.clientWidth && line.right <= box.right && box.height < 40; })).toBe(true);
  // WaterFlex did not say whether the payment was billed, and no "No" is made up for it.
  await expect(card("Transactions").getByRole("row").filter({ hasText: "Payment, Thank You" }).getByRole("cell").last()).toHaveText("Not given");
  await expect(card("Equipment")).toContainText("Hot and Cold Cooler");
  await importRows("balances", "account_number,period,amount", `${MAIN},CURRENT_BALANCE,12.34`);
  await expect(card("Balances")).toContainText("$12.34", PUSHED);
  await page.goto(customerHref(NONE));
  await expect(card("Balances")).toContainText("Balances: this customer has none.");
});

test("a customer may be written to where the check marks are, and statements name the address the portal has", async ({ page }) => {
  await importRows("billing", "account_number,marketing,send_statements_to", `${MAIN},yes,Service Address`, `${NONE},no,Head Office`);
  await open(page, MAIN, "details");
  const section = page.getByRole("region", { name: "Communication Preferences" });
  await expect(section.getByRole("columnheader")).toHaveText(["Phone", "Text Messages", "Email", "Emails"]);
  await expect(fact(page, "Marketing")).toHaveText("Yes");
  const account = await prisma.account.findFirstOrThrow({ where: { accountNumber: MAIN } });
  await expect(fact(page, "Send Statements To")).toHaveText(`Service Address (${account.line1}, ${account.city}, ${account.state} ${account.postalCode})`);
  // The order the design has them in.
  const order = ["Payment Preferences", "Billing Preferences", "Statement Delivery", "Communication Preferences", "Account Status", "Fees & Discounts", "Tax Details", "Custom Fields"];
  const names = await page.getByRole("main").getByRole("heading", { level: 2 }).allTextContents();
  expect(names.filter(name => order.includes(name))).toEqual(order);

  // Asked not to be written to, it says so in words, and an open page follows.
  await prisma.accountProfile.upsert({ where: { accountId: account.id }, create: { accountId: account.id, textOptOut: true }, update: { textOptOut: true } });
  await expect(section).toContainText("Do Not Send", PUSHED);
  await open(page, NONE, "details");
  await expect(fact(page, "Send Statements To")).toHaveText("Head Office");
});

test("a page's actions are level with its title, and its tables reach their card's edges", async ({ page }) => {
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ["deliveries", "transactions", "equipment", "work-orders", "tasks"] as const) {
      await open(page, MAIN, name);
      const gap = await page.getByRole("main").getByRole("heading", { level: 1 }).evaluate(title => {
        const actions = title.closest("header")?.lastElementChild, middle = (item: Element) => { const box = item.getBoundingClientRect(); return box.top + box.height / 2; };
        return actions === null || actions === undefined ? null : Math.abs(middle(title) - middle(actions));
      });
      expect(gap, `${name} at ${width}`).not.toBeNull();
      expect(gap, `${name} at ${width}`).toBeLessThanOrEqual(1);
    }
    await open(page, MAIN, "billing");
    const inset = (region: string) => page.getByRole("region", { name: region }).getByRole("table").evaluate(table => {
      const inner = table.getBoundingClientRect(), outer = table.closest("section")?.getBoundingClientRect();
      return outer === undefined ? null : [Math.round(inner.left - outer.left), Math.round(outer.right - inner.right)];
    });
    expect(await inset("Documents")).toEqual([0, 0]);
    await open(page, MAIN, "details");
    expect(await inset("Price Overrides")).toEqual([0, 0]);
    // The price list opens beside its row, whole and inside the page.
    await page.getByText("Cumulative", { exact: true }).click();
    const list = await page.getByRole("region", { name: "Price Overrides" }).getByRole("table").last().boundingBox();
    expect(list !== null && list.x > 0 && list.x + list.width <= width).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});
