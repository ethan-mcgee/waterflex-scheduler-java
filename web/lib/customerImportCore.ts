import { z } from "zod";
import { centsToDecimal, parseCents, parseUnitPrice } from "./moneyCore";
import { required } from "./contracts";
import { readCsv, type ImportProblem } from "./waterflexImportCore";

/**
 * Reading what WaterFlex knows about its customers from CSV files, one kind of record per file: which columns each kind
 * has and how each is read. Pure parsing, shared by scripts/import-customer-data.ts, the Omaha demo and their tests.
 *
 * WaterFlex has not supplied an export of these yet, so the column names are the portal's own. A value the file does not
 * give stays null; a row that cannot be read is reported and skipped.
 */

/** How a filled cell is read (undefined: it cannot be), and what a problem says it should have been. */
interface Reader<T> { what: string; read: (text: string) => T | undefined }
interface ColumnFacts { names: readonly [string, ...string[]]; what: string; required: boolean }
/** Each column's spellings in the file (the first is the usual one), beside the type that reads it. */
const COLUMNS = z.registry<ColumnFacts>();

const cell = <T,>({ what, read }: Reader<T>) => z.string("is blank").transform((written, context): T => {
  const value = read(written);
  if (value !== undefined) return value;
  context.addIssue({ code: "custom", message: `must be ${what}` });
  return z.NEVER;
});
/** A column whose value may be missing, which reads as null. */
const optional = <T,>(reader: Reader<T>, ...names: [string, ...string[]]) => cell(reader).nullable().register(COLUMNS, { names, what: reader.what, required: false });
/** A column every row must fill. */
const needed = <T,>(reader: Reader<T>, ...names: [string, ...string[]]) => cell(reader).register(COLUMNS, { names, what: reader.what, required: true });

const words: Reader<string> = { what: "text", read: text => text };
/** Money, as the exact decimal the database takes. */
const amount: Reader<string> = { what: "an amount of money", read: text => { const cents = parseCents(text); return cents === null ? undefined : centsToDecimal(cents); } };
const perUnit: Reader<string> = { what: "a price with at most four decimals", read: text => parseUnitPrice(text) ?? undefined };
const quantity: Reader<string> = { what: "a quantity with at most two decimals", read: amount.read };
const percent: Reader<string> = { what: "a percentage", read: text => { const match = /^(\d{1,3}(?:\.\d{1,3})?)\s*%?$/.exec(text); return match?.[1]; } };
const whole: Reader<number> = { what: "a whole number", read: text => /^\d{1,6}$/.test(text) ? Number(text) : undefined };
const YES_NO: Readonly<Record<string, boolean>> = { yes: true, y: true, true: true, "1": true, no: false, n: false, false: false, "0": false };
const yesNo: Reader<boolean> = { what: "yes or no", read: text => YES_NO[text.toLowerCase()] };

/** A calendar day written 2026-01-31 or 1/31/2026, as midnight UTC, which is how a date column holds it. A two-digit year is refused. */
export function readDay(text: string): Date | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text), american = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const [year, month, dayOfMonth] = iso !== null ? [iso[1], iso[2], iso[3]] : american !== null ? [american[3], american[1], american[2]] : [];
  if (year === undefined || month === undefined || dayOfMonth === undefined) return undefined;
  const written = `${year}-${month.padStart(2, "0")}-${dayOfMonth.padStart(2, "0")}`;
  const date = new Date(`${written}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(written) ? date : undefined;
}
const day: Reader<Date> = { what: "a date such as 2026-01-31 or 1/31/2026", read: readDay };

/** One of a few values, however it is cased and spaced: "Last Statement" is LAST_STATEMENT. */
function choice<const V extends string>(...values: readonly V[]): Reader<V> {
  return { what: `one of ${values.join(", ")}`, read: text => { const written = text.toUpperCase().replace(/[^A-Z]+/g, "_"); return values.find(value => value === written); } };
}
/** A tax ID may be a person's Social Security number, so only its last four digits are ever kept. */
const lastFour: Reader<string> = { what: "a tax ID with at least four digits", read: text => { const digits = text.replace(/\D/g, ""); return digits.length < 4 ? undefined : digits.slice(-4); } };

/** Made anew for each kind, as the registry keeps one entry per column. */
const account = () => needed(words, "account_number");

export const CUSTOMER_KINDS = {
  products: z.object({ externalId: needed(words, "product_code", "code"), name: needed(words, "name", "description"), unitPrice: optional(perUnit, "unit_price"), taxable: optional(yesNo, "taxable"), active: optional(yesNo, "active") }),
  billing: z.object({ accountNumber: account(), billingCode: optional(words, "billing_code"), billBy: optional(words, "bill_by"), statementType: optional(words, "statement_type"), terms: optional(words, "terms"),
    billingCycle: optional(words, "billing_cycle"), statementMessage: optional(words, "statement_message"), poNumber: optional(words, "po_number"), autopayMethod: optional(words, "autopay_method"),
    autopayLimit: optional(amount, "autopay_limit"), payByInvoice: optional(yesNo, "pay_by_invoice"), lastPaymentDate: optional(day, "last_payment_date"), lastPaymentAmount: optional(amount, "last_payment_amount"),
    sendStatementsTo: optional(words, "send_statements_to"), processingOption: optional(words, "processing_option"), mailInvoices: optional(yesNo, "mail_invoices"), receiveInserts: optional(yesNo, "receive_inserts"),
    includeRouteInvoices: optional(yesNo, "include_route_invoices"), groupBilling: optional(yesNo, "group_billing"), marketing: optional(yesNo, "marketing"), status: optional(words, "status"),
    customerType: optional(words, "customer_type"), startDate: optional(day, "start_date"), standbyReason: optional(words, "standby_reason"), reinstateDate: optional(day, "reinstate_date"),
    terminationReason: optional(words, "termination_reason"), terminationDate: optional(day, "termination_date"), creditStatus: optional(words, "credit_status"), creditLimit: optional(amount, "credit_limit"),
    creditWarning: optional(words, "credit_warning"), sendDelinquentNotices: optional(yesNo, "send_delinquent_notices"), signatureRequired: optional(yesNo, "signature_required"),
    mapOptimization: optional(words, "map_optimization"), lateChargeCode: optional(words, "late_charge_code"), financeCharge: optional(yesNo, "finance_charge"), financeChargeRate: optional(percent, "finance_charge_rate"),
    paperStatementFee: optional(yesNo, "paper_statement_fee"), fuelSurcharge: optional(yesNo, "fuel_surcharge"), discountInvoices: optional(yesNo, "discount_invoices"), discountRate: optional(percent, "discount_rate"),
    taxExempt: optional(yesNo, "tax_exempt"), taxIdLastFour: optional(lastFour, "tax_id"), stateTaxCode: optional(words, "state_tax_code"), localTaxCode: optional(words, "local_tax_code"),
    otherTaxCode: optional(words, "other_tax_code"), deliveryInstructions: optional(words, "delivery_instructions"), noticeDate: optional(day, "notice_date"), noticeLetter: optional(words, "notice_letter"),
    noticeBalance: optional(amount, "notice_balance"), noticePeriod: optional(words, "notice_period"), delinquentBalance: optional(amount, "delinquent_balance") }),
  balances: z.object({ accountNumber: account(), period: needed(choice("LAST_STATEMENT", "CURRENT_TRANSACTIONS", "CURRENT_BALANCE"), "period"), amount: needed(amount, "amount"), days0: optional(amount, "days_0_30"), days31: optional(amount, "days_31_60"),
    days61: optional(amount, "days_61_90"), days91: optional(amount, "days_91_120"), days121: optional(amount, "days_121_150"), days151: optional(amount, "days_over_150") }),
  invoices: z.object({ accountNumber: account(), externalId: needed(words, "invoice_number"), status: needed(words, "status"), invoiceDate: needed(day, "invoice_date", "date"), total: needed(amount, "total"), openAmount: optional(amount, "open_amount"),
    subtotal: optional(amount, "subtotal"), netDeposit: optional(amount, "net_deposit"), freight: optional(amount, "freight"), discount: optional(amount, "discount"), tax: optional(amount, "tax"), terms: optional(words, "terms"),
    shipVia: optional(words, "ship_via"), shipDate: optional(day, "ship_date"), poNumber: optional(words, "po_number"), soNumber: optional(words, "so_number") }),
  "invoice-lines": z.object({ parentId: needed(words, "invoice_number"), description: needed(words, "description"), shipped: optional(quantity, "shipped"), returned: optional(quantity, "returned"), unitPrice: optional(perUnit, "unit_price"),
    extendedPrice: optional(amount, "extended_price"), tax: optional(amount, "tax"), total: optional(amount, "total") }),
  documents: z.object({ accountNumber: account(), externalId: needed(words, "document_id"), type: needed(choice("STATEMENT", "DOCUMENT"), "type"), name: needed(words, "name"), documentDate: needed(day, "document_date", "date") }),
  deliveries: z.object({ accountNumber: account(), externalId: needed(words, "delivery_number"), status: needed(words, "status"), deliveryDate: needed(day, "delivery_date", "date"), poNumber: optional(words, "po_number"), truck: optional(words, "truck"),
    route: optional(words, "route"), stop: optional(words, "stop"), instructions: optional(words, "instructions"), message: optional(words, "message"), invoiceNumber: optional(words, "invoice_number"), total: optional(amount, "total") }),
  "delivery-lines": z.object({ parentId: needed(words, "delivery_number"), description: needed(words, "description"), quantity: optional(quantity, "quantity"), returned: optional(quantity, "returned"), unitPrice: optional(perUnit, "unit_price"),
    extendedPrice: optional(amount, "extended_price"), tax: optional(amount, "tax"), total: optional(amount, "total") }),
  services: z.object({ accountNumber: account(), externalId: needed(words, "service_number"), type: needed(choice("DELIVERY", "RENTAL", "CONTRACT", "DELIVERY_RENTAL"), "type"), code: optional(words, "service_code"), description: optional(words, "description"),
    startDate: optional(day, "start_date"), salesperson: optional(words, "salesperson"), poNumber: optional(words, "po_number"), terminationReason: optional(words, "termination_reason"), terminationDate: optional(day, "termination_date"),
    standbyReason: optional(words, "standby_reason"), reinstateDate: optional(day, "reinstate_date"), standbyUnits: optional(quantity, "standby_units"), rate: optional(perUnit, "rate"), standbyTotal: optional(amount, "standby_total"),
    standbyTax: optional(amount, "standby_tax"), nextDate: optional(day, "next_date"), tickets: optional(yesNo, "tickets"), standardQuantity: optional(quantity, "standard_quantity"), transactionCode: optional(words, "transaction_code"),
    locationNumber: optional(words, "location_number"), location: optional(words, "location"), cycleType: optional(words, "cycle_type"), frequency: optional(words, "frequency"), annualBilling: optional(words, "annual_billing"),
    nextAnnualDate: optional(day, "next_annual_date"), discount: optional(amount, "discount"), equipmentDeposit: optional(amount, "equipment_deposit"), crateDeposit: optional(amount, "crate_deposit"),
    rateChangeDate: optional(day, "rate_change_date"), previousRate: optional(perUnit, "previous_rate"), paymentAmount: optional(amount, "payment_amount"), remainingBalance: optional(amount, "remaining_balance"),
    nextPaymentDate: optional(day, "next_payment_date"), remainingTerms: optional(whole, "remaining_terms"), originalTerms: optional(whole, "original_terms"), loanNumber: optional(words, "loan_number"), loanDate: optional(day, "loan_date"),
    interestRate: optional(percent, "interest_rate"), firstPaymentDate: optional(day, "first_payment_date"), saleAmount: optional(amount, "sale_amount"), downPayment: optional(amount, "down_payment"),
    amountFinanced: optional(amount, "amount_financed"), interestToDate: optional(amount, "interest_to_date"), interestThisYear: optional(amount, "interest_this_year"), employee: optional(words, "employee") }),
  "service-stops": z.object({ parentId: needed(words, "service_number"), route: optional(words, "route"), truck: optional(words, "truck"), stop: optional(words, "stop") }),
  transactions: z.object({ accountNumber: account(), externalId: needed(words, "transaction_id"), transactionDate: needed(day, "transaction_date", "date"), description: needed(words, "description"), total: needed(amount, "total"),
    invoiceNumber: optional(words, "invoice_number"), reference: optional(words, "reference"), billed: optional(yesNo, "billed"), statementDate: optional(day, "statement_date"), quantity: optional(quantity, "quantity"),
    returned: optional(quantity, "returned"), unitPrice: optional(perUnit, "unit_price"), tax: optional(amount, "tax") }),
  equipment: z.object({ accountNumber: account(), externalId: needed(words, "equipment_id"), description: needed(words, "description"), serialNumber: optional(words, "serial_number"), owner: optional(words, "owner"), serviceNumber: optional(words, "service_number"),
    condition: optional(words, "condition"), location: optional(words, "location"), vendorInvoiceNumber: optional(words, "vendor_invoice_number"), installedDate: optional(day, "installed_date"),
    warrantyDate: optional(day, "warranty_date"), extendedWarrantyDate: optional(day, "extended_warranty_date") }),
  prices: z.object({ accountNumber: account(), externalId: needed(words, "price_id"), description: needed(words, "description"), reason: optional(words, "reason"), breakType: optional(choice("CUMULATIVE", "INCREMENTAL"), "break_type"),
    deposit: optional(perUnit, "deposit"), unitPrice: optional(perUnit, "unit_price") }),
  "price-breaks": z.object({ parentId: needed(words, "price_id"), atLeast: needed(quantity, "at_least"), upTo: optional(quantity, "up_to"), price: needed(perUnit, "price") }),
  deposits: z.object({ accountNumber: account(), externalId: needed(words, "deposit_id"), description: needed(words, "description"), quantity: optional(quantity, "quantity"), amount: optional(amount, "amount") }),
  "custom-fields": z.object({ accountNumber: account(), externalId: needed(words, "field_name"), value: optional(words, "value"), showOnWorkOrder: optional(yesNo, "show_on_work_order") }),
} as const;

export type CustomerKind = keyof typeof CUSTOMER_KINDS;
export const IMPORT_KINDS = ["products", "billing", "balances", "invoices", "invoice-lines", "documents", "deliveries", "delivery-lines", "services", "service-stops", "transactions", "equipment",
  "prices", "price-breaks", "deposits", "custom-fields"] as const satisfies readonly CustomerKind[];
export const isCustomerKind = (value: string): value is CustomerKind => IMPORT_KINDS.some(kind => kind === value);

/** A row of one kind: a needed column always has its value, and any other is null when the file does not give it. */
export type CustomerRow<K extends CustomerKind> = z.output<(typeof CUSTOMER_KINDS)[K]>;

/** A kind's columns, by the name the portal gives each. */
export function columnsOf(kind: CustomerKind): (ColumnFacts & { key: string })[] {
  const shape: Readonly<Record<string, z.ZodType>> = CUSTOMER_KINDS[kind].shape;
  return Object.entries(shape).map(([key, type]) => ({ key, ...required(COLUMNS.get(type), `${kind} column ${key}`) }));
}

export interface ParsedRows<K extends CustomerKind> { rows: { line: number; row: CustomerRow<K> }[]; problems: ImportProblem[] }

/** The columns that make a row the only one of its kind; a kind of lines has none, as its order is what tells lines apart. */
const KEYS: Readonly<Record<CustomerKind, readonly string[]>> = { products: ["externalId"], billing: ["accountNumber"], balances: ["accountNumber", "period"], invoices: ["externalId"], "invoice-lines": [], documents: ["externalId"],
  deliveries: ["externalId"], "delivery-lines": [], services: ["externalId"], "service-stops": [], transactions: ["externalId"], equipment: ["externalId"], prices: ["externalId"], "price-breaks": [], deposits: ["externalId"],
  "custom-fields": ["accountNumber", "externalId"] };

/** The same types, each tied to its own kind's row. */
const READERS: { [K in CustomerKind]: z.ZodType<CustomerRow<K>> } = CUSTOMER_KINDS;

/** Reads a file of one kind. Every missing column is named at once; a row that cannot be read, or repeats an earlier one, is a problem. */
export function parseCustomerData<K extends CustomerKind>(kind: K, text: string): ParsedRows<K> {
  const table = readCsv(text);
  const columns = columnsOf(kind).map(column => ({ ...column, at: table.header.findIndex(name => column.names.includes(name)) }));
  const missing = columns.filter(column => column.required && column.at === -1).map(column => column.names.join(" or "));
  if (missing.length > 0) throw new Error(`The CSV is missing the column${missing.length > 1 ? "s" : ""} ${missing.join(", ")}`);
  const rows: ParsedRows<K>["rows"] = [], problems: ImportProblem[] = [], seen = new Set<string>();
  for (const { line, values } of table.rows) {
    const cells = Object.fromEntries(columns.map(({ key, at }) => { const written = values[at]?.trim() ?? ""; return [key, written === "" ? null : written]; }));
    const read = READERS[kind].safeParse(cells);
    if (!read.success) {
      problems.push({ line, message: read.error.issues.map(issue => `${columns.find(column => column.key === issue.path[0])?.names[0] ?? "row"} ${issue.message}`).join("; ") });
      continue;
    }
    const key = KEYS[kind].map(name => cells[name]).join(" ");
    if (key !== "" && seen.has(key)) { problems.push({ line, message: `${key} appears more than once; the first row is kept` }); continue; }
    seen.add(key);
    rows.push({ line, row: read.data });
  }
  return { rows, problems };
}
