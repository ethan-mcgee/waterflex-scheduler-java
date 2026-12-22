import { required } from "./contracts";
import type { CustomerKind, CustomerRow } from "./customerImportCore";
import { addCalendarDays } from "./date";
import { createSeededRandom } from "./fakeDataCore";
import { centsToDecimal } from "./moneyCore";

/**
 * What the Omaha demo's fictional customers buy, owe and rent, as rows of the same kinds an import has. Plain data
 * worked out from today's date and a fixed seed, and it adds up: an invoice is the sum of its lines, a balance the sum
 * of the open invoices, and its ages the sum of those. The last customer has nothing, as a real one may.
 */

export type DemoData = { [K in CustomerKind]: CustomerRow<K>[] };

const SEED = 20261222;
const TAX_PER_MILLE = 55;
const INVOICE_MONTHS = 6;
const WEEKS_BETWEEN_DELIVERIES = 4;
const PRODUCTS = [
  { code: "BW05", name: "Bottled Water, 5 Gallon", cents: 697, taxable: true }, { code: "BW03", name: "Bottled Water, 3 Gallon", cents: 549, taxable: true },
  { code: "SALT40", name: "Softener Salt, 40 lb", cents: 899, taxable: true }, { code: "FILT10", name: "Carbon Filter, 10 Inch", cents: 1895, taxable: true },
  { code: "CUPS", name: "Paper Cups, 200", cents: 1249, taxable: true }, { code: "RENTCOOL", name: "Cooler Rental, Monthly", cents: 1295, taxable: true },
  { code: "RENTSOFT", name: "Softener Rental, Monthly", cents: 3450, taxable: true }, { code: "FUEL", name: "Fuel Surcharge", cents: 195, taxable: false },
] as const;
type Product = (typeof PRODUCTS)[number];
const TYPES = ["DELIVERY", "RENTAL", "DELIVERY_RENTAL", "CONTRACT"] as const;
const EQUIPMENT = ["Hot and Cold Cooler", "Water Softener, 32K", "Reverse Osmosis System", "Whole House Filter"] as const;
const LOCATIONS = ["Kitchen", "Garage", "Basement", "Break Room"] as const;
const SALESPEOPLE = ["Demo Sales", "Demo Counter"] as const;

const utc = (date: string) => new Date(`${date}T00:00:00.000Z`);
const daysBetween = (from: string, to: string) => Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);
/** The first of the month, some months before a date's own. */
function monthStart(date: string, monthsBack: number): string {
  const first = utc(date);
  first.setUTCDate(1);
  first.setUTCMonth(first.getUTCMonth() - monthsBack);
  return first.toISOString().slice(0, 10);
}
const AGES = [["days0", 30], ["days31", 60], ["days61", 90], ["days91", 120], ["days121", 150], ["days151", Infinity]] as const;

export function planDemoCustomerData(accountNumbers: readonly string[], today: string): DemoData {
  const random = createSeededRandom(SEED);
  const pick = <T,>(values: readonly T[]): T => required(values[Math.floor(random() * values.length)], "demo choice");
  const data: DemoData = { products: PRODUCTS.map(({ code, name, cents, taxable }) => ({ externalId: code, name, unitPrice: centsToDecimal(cents), taxable, active: true })), billing: [], balances: [], invoices: [],
    "invoice-lines": [], documents: [], deliveries: [], "delivery-lines": [], services: [], "service-stops": [], transactions: [], equipment: [], prices: [], "price-breaks": [], deposits: [], "custom-fields": [] };
  const statementDate = monthStart(today, 0);

  accountNumbers.slice(0, -1).forEach((accountNumber, index) => {
    const type = required(TYPES[index % TYPES.length], "demo service type");
    const delivers = type === "DELIVERY" || type === "DELIVERY_RENTAL", rents = type === "RENTAL" || type === "DELIVERY_RENTAL", contract = type === "CONTRACT";
    const late = index % 7 === 3, number = 1000 + index, serviceNumber = String(70_000 + index), bottles = 2 + Math.floor(random() * 6);
    const startDate = addCalendarDays(today, -400 - Math.floor(random() * 2000));
    const line = (product: Product, quantity: number) => {
      const extended = product.cents * quantity, tax = product.taxable ? Math.round(extended * TAX_PER_MILLE / 1000) : 0;
      return { product, quantity, extended, tax, total: extended + tax };
    };
    const product = (code: Product["code"]) => required(PRODUCTS.find(item => item.code === code), code);
    const usual = [...(delivers ? [line(product("BW05"), bottles), line(product("FUEL"), 1)] : []), ...(rents ? [line(product(type === "RENTAL" ? "RENTSOFT" : "RENTCOOL"), 1)] : []), ...(contract ? [line(product("SALT40"), 3)] : [])];
    const priced = (items: typeof usual) => items.map(item => ({ description: item.product.name, unitPrice: centsToDecimal(item.product.cents), extendedPrice: centsToDecimal(item.extended), tax: centsToDecimal(item.tax), total: centsToDecimal(item.total) }));

    // One invoice a month, on the first. Most customers owe only the latest; a late one owes the last four.
    const open: { date: string; cents: number }[] = [];
    let lastPayment: { date: string; cents: number } | null = null;
    for (let back = INVOICE_MONTHS - 1; back >= 0; back -= 1) {
      const date = monthStart(today, back), invoiceNumber = String(20_000_000 + index * 100 + back);
      const items = [...usual, ...(back % 3 === index % 3 ? [line(pick(PRODUCTS.slice(2, 5)), 1)] : [])];
      const subtotal = items.reduce((sum, item) => sum + item.extended, 0), tax = items.reduce((sum, item) => sum + item.tax, 0), total = subtotal + tax;
      const owed = back < (late ? 4 : 1);
      if (owed) open.push({ date, cents: total });
      data.invoices.push({ accountNumber, externalId: invoiceNumber, status: owed ? "Open" : "Issued", invoiceDate: utc(date), total: centsToDecimal(total), openAmount: owed ? centsToDecimal(total) : "0.00", subtotal: centsToDecimal(subtotal),
        netDeposit: "0.00", freight: "0.00", discount: "0.00", tax: centsToDecimal(tax), terms: "Net 30", shipVia: delivers ? "Route Truck" : null, shipDate: delivers ? utc(date) : null, poNumber: index % 5 === 0 ? `45${number}` : null, soNumber: null });
      priced(items).forEach((item, position) => {
        const quantity = centsToDecimal(required(items[position], "demo line").quantity * 100);
        data["invoice-lines"].push({ parentId: invoiceNumber, shipped: quantity, returned: null, ...item });
        data.transactions.push({ accountNumber, externalId: `${invoiceNumber}-${position + 1}`, transactionDate: utc(date), description: item.description, total: item.total, invoiceNumber, reference: null, billed: true, statementDate: utc(date),
          quantity, returned: null, unitPrice: item.unitPrice, tax: item.tax });
      });
      if (!owed) {
        lastPayment = { date: addCalendarDays(date, 12), cents: total };
        data.transactions.push({ accountNumber, externalId: `${invoiceNumber}-P`, transactionDate: utc(lastPayment.date), description: "Payment, Thank You", total: centsToDecimal(-total), invoiceNumber, reference: String(80_000 + index * 10 + back),
          billed: true, statementDate: utc(monthStart(today, back - 1)), quantity: null, returned: null, unitPrice: null, tax: null });
      }
      data.documents.push({ accountNumber, externalId: `ST-${invoiceNumber}`, type: "STATEMENT", name: `Statement ${date}.pdf`, documentDate: utc(date) });
    }
    if (contract) data.documents.push({ accountNumber, externalId: `CT-${number}`, type: "DOCUMENT", name: "Sales Contract.pdf", documentDate: utc(startDate) });

    // A charge since the last statement, not on an invoice yet.
    const since = index % 2 === 0 && today > statementDate ? line(product("CUPS"), 1) : null;
    if (since !== null) data.transactions.push({ accountNumber, externalId: `${number}-NEW`, transactionDate: utc(addCalendarDays(today, -1)), description: since.product.name, total: centsToDecimal(since.total), invoiceNumber: null, reference: null, billed: false,
      statementDate: null, quantity: "1.00", returned: null, unitPrice: centsToDecimal(since.product.cents), tax: centsToDecimal(since.tax) });
    const balance = (period: "LAST_STATEMENT" | "CURRENT_TRANSACTIONS" | "CURRENT_BALANCE", owed: readonly { date: string; cents: number }[], on: string) => {
      const aged = { days0: 0, days31: 0, days61: 0, days91: 0, days121: 0, days151: 0 };
      for (const item of owed) aged[required(AGES.find(([, last]) => daysBetween(item.date, on) <= last), "demo age")[0]] += item.cents;
      data.balances.push({ accountNumber, period, amount: centsToDecimal(owed.reduce((sum, item) => sum + item.cents, 0)), days0: centsToDecimal(aged.days0), days31: centsToDecimal(aged.days31), days61: centsToDecimal(aged.days61),
        days91: centsToDecimal(aged.days91), days121: centsToDecimal(aged.days121), days151: centsToDecimal(aged.days151) });
    };
    const recent = since === null ? [] : [{ date: addCalendarDays(today, -1), cents: since.total }];
    balance("LAST_STATEMENT", open, statementDate);
    balance("CURRENT_TRANSACTIONS", recent, today);
    balance("CURRENT_BALANCE", [...open, ...recent], today);

    const overdue = open.filter(item => daysBetween(item.date, today) > 30).reduce((sum, item) => sum + item.cents, 0);
    data.billing.push({ accountNumber, billingCode: "Monthly", billBy: "Invoice", statementType: index % 3 === 0 ? "Paper" : "Email", terms: "Net 30", billingCycle: "1", statementMessage: null, poNumber: index % 5 === 0 ? `45${number}` : null,
      autopayMethod: index % 4 === 1 ? "Checking" : null, autopayLimit: index % 4 === 1 ? "100.00" : null, payByInvoice: true, lastPaymentDate: lastPayment === null ? null : utc(lastPayment.date),
      lastPaymentAmount: lastPayment === null ? null : centsToDecimal(lastPayment.cents), sendStatementsTo: "Service Address", processingOption: index % 3 === 0 ? "Print and Mail" : "Online Only", mailInvoices: index % 3 === 0, receiveInserts: true,
      includeRouteInvoices: delivers, groupBilling: false, marketing: index % 2 === 0, status: "Active", customerType: index % 6 === 5 ? "Commercial" : "Residential", startDate: utc(startDate), standbyReason: null, reinstateDate: null, terminationReason: null,
      terminationDate: null, creditStatus: late ? "Watch" : "Normal", creditLimit: "500.00", creditWarning: late ? "Over 60 days past due" : null, sendDelinquentNotices: true, signatureRequired: index % 6 === 5, mapOptimization: "Include", lateChargeCode: "Standard",
      financeCharge: true, financeChargeRate: "1.5", paperStatementFee: index % 3 === 0, fuelSurcharge: delivers, discountInvoices: false, discountRate: null, taxExempt: false, taxIdLastFour: null, stateTaxCode: "NE", localTaxCode: "OMAHA", otherTaxCode: null,
      deliveryInstructions: delivers && index % 3 === 0 ? "Leave full bottles by the side door and take the empty ones." : null, noticeDate: late ? utc(statementDate) : null, noticeLetter: late ? "60 Days Notice" : null, noticePeriod: late ? "Month" : null,
      noticeBalance: late ? centsToDecimal(overdue) : null, delinquentBalance: late ? centsToDecimal(overdue) : null });

    // A delivery every four weeks: four past ones, and three to come. One customer in nine has one that was missed.
    const next = addCalendarDays(today, 1 + Math.floor(random() * 25)), route = String(1 + index % 6), truck = String(1 + index % 3), stop = String(1 + Math.floor(random() * 30));
    if (delivers) for (let step = -4; step <= 2; step += 1) {
      const date = addCalendarDays(next, step * WEEKS_BETWEEN_DELIVERIES * 7), deliveryNumber = String(480_000 + index * 10 + step + 4), missed = step === -1 && index % 9 === 0;
      const items = usual.filter(item => item.product.code !== "RENTCOOL");
      data.deliveries.push({ accountNumber, externalId: deliveryNumber, status: step >= 0 || missed ? "Scheduled" : "Delivered", deliveryDate: utc(date), poNumber: index % 5 === 0 ? `45${number}` : null, truck, route, stop, instructions: null,
        message: missed ? "Not home. Try again." : null, invoiceNumber: null, total: centsToDecimal(items.reduce((sum, item) => sum + item.total, 0)) });
      priced(items).forEach((item, position) => data["delivery-lines"].push({ parentId: deliveryNumber, quantity: centsToDecimal(required(items[position], "demo line").quantity * 100),
        returned: step < 0 && !missed && position === 0 ? centsToDecimal(Math.max(0, bottles - Math.floor(random() * 3)) * 100) : null, ...item }));
    }

    const rented = rents ? product(type === "RENTAL" ? "RENTSOFT" : "RENTCOOL") : null;
    const nothing = { terminationReason: null, terminationDate: null, standbyReason: null, reinstateDate: null, standbyUnits: null, standbyTotal: null, standbyTax: null, transactionCode: null, locationNumber: null, location: null, cycleType: null, frequency: null,
      annualBilling: null, nextAnnualDate: null, discount: null, equipmentDeposit: null, crateDeposit: null, rateChangeDate: null, previousRate: null, paymentAmount: null, remainingBalance: null, nextPaymentDate: null, remainingTerms: null, originalTerms: null,
      loanNumber: null, loanDate: null, interestRate: null, firstPaymentDate: null, saleAmount: null, downPayment: null, amountFinanced: null, interestToDate: null, interestThisYear: null, employee: null, tickets: null, standardQuantity: null, nextDate: null, rate: null };
    const paid = 6 + index % 20;
    data.services.push({ ...nothing, accountNumber, externalId: serviceNumber, type, code: delivers ? "BW05" : rents ? "RENTSOFT" : "SALE", description: delivers ? "Bottled Water" : rents ? "Softener Rental" : "Equipment Sale", startDate: utc(startDate),
      salesperson: pick(SALESPEOPLE), poNumber: index % 5 === 0 ? `45${number}` : null, location: pick(LOCATIONS),
      ...(delivers ? { nextDate: utc(next), tickets: true, standardQuantity: centsToDecimal(bottles * 100), transactionCode: "BW05 Bottled Water", cycleType: "Regular Cycle", frequency: "Every 4 Weeks", crateDeposit: centsToDecimal(bottles * 700) } : {}),
      ...(rented === null ? {} : { rate: centsToDecimal(rented.cents), frequency: delivers ? "Every 4 Weeks" : "Monthly", equipmentDeposit: "50.00", previousRate: centsToDecimal(rented.cents - 100), rateChangeDate: utc(addCalendarDays(today, -200)),
        ...(delivers ? {} : { nextDate: utc(monthStart(today, -1)) }) }),
      ...(contract ? { saleAmount: "1800.00", downPayment: "360.00", amountFinanced: "1440.00", paymentAmount: "40.00", originalTerms: 36, remainingTerms: 36 - paid, remainingBalance: centsToDecimal((36 - paid) * 4000), interestRate: "0", interestToDate: "0.00",
        interestThisYear: "0.00", loanNumber: String(number), loanDate: utc(startDate), firstPaymentDate: utc(monthStart(today, paid - 1)), nextPaymentDate: utc(monthStart(today, -1)), employee: pick(SALESPEOPLE) } : {}) });
    if (delivers) data["service-stops"].push({ parentId: serviceNumber, route, truck, stop });

    for (let piece = 0; piece < 1 + index % 3; piece += 1) {
      const installed = addCalendarDays(startDate, piece * 30);
      data.equipment.push({ accountNumber, externalId: `EQ-${number}-${piece + 1}`, description: required(EQUIPMENT[(index + piece) % EQUIPMENT.length], "demo equipment"), serialNumber: `DM${number}${piece + 1}`, owner: contract ? "Customer" : "Dealer", serviceNumber,
        condition: pick(["New", "Used"]), location: pick(LOCATIONS), vendorInvoiceNumber: null, installedDate: utc(installed), warrantyDate: utc(addCalendarDays(installed, 365)), extendedWarrantyDate: contract ? utc(addCalendarDays(installed, 1095)) : null });
    }
    if (delivers) data.deposits.push({ accountNumber, externalId: `DP-${number}`, description: "Bottle Deposit", quantity: centsToDecimal(bottles * 100), amount: centsToDecimal(bottles * 700) });
    if (index % 5 === 0) {
      data.prices.push({ accountNumber, externalId: `PR-${number}`, description: "Softener Salt, 40 lb", reason: "Long-time customer", breakType: null, deposit: null, unitPrice: "8.2500" },
        { accountNumber, externalId: `PB-${number}`, description: "Bottled Water, 5 Gallon", reason: "Quantity pricing", breakType: "CUMULATIVE", deposit: "7.00", unitPrice: null });
      [["1.00", "9.00", "6.97"], ["10.00", "19.00", "6.50"], ["20.00", null, "5.95"]].forEach(([atLeast, upTo, price]) => data["price-breaks"].push({ parentId: `PB-${number}`, atLeast: required(atLeast, "break"), upTo: upTo ?? null, price: required(price, "break") }));
    }
    data["custom-fields"].push({ accountNumber, externalId: "Gate Code", value: index % 4 === 0 ? String(1000 + index * 37) : null, showOnWorkOrder: true }, { accountNumber, externalId: "Water Hardness", value: `${8 + index % 18} gpg`, showOnWorkOrder: true });
  });
  return data;
}
