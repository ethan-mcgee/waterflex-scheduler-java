import { prisma } from "./prisma";
import type { HistoryFilter } from "./customerDataCore";
import { isCustomerKind, type CustomerKind } from "./customerImportCore";

/**
 * A customer's imported data, read for the pages. Every query names the client as well as the account. What a row does
 * not have is null, and `importedKinds` says whether a kind that has no rows was ever imported.
 */

export async function importedKinds(clientId: string): Promise<ReadonlySet<CustomerKind>> {
  const rows = await prisma.customerDataImport.findMany({ where: { clientId }, select: { kind: true } });
  return new Set(rows.map(row => row.kind).filter(isCustomerKind));
}

export const customerBilling = (clientId: string, accountId: string) => prisma.accountBilling.findFirst({ where: { clientId, accountId } });

const PERIODS = ["LAST_STATEMENT", "CURRENT_TRANSACTIONS", "CURRENT_BALANCE"] as const;
export const PERIOD_LABELS: Readonly<Record<(typeof PERIODS)[number], string>> = { LAST_STATEMENT: "Last Statement", CURRENT_TRANSACTIONS: "Current Transactions", CURRENT_BALANCE: "Current Balance" };
/** The balances WaterFlex gave, in the order they are read: what was owed, what changed, what is owed. */
export async function customerBalances(clientId: string, accountId: string) {
  const rows = await prisma.accountBalance.findMany({ where: { clientId, accountId } });
  return PERIODS.flatMap(period => { const row = rows.find(item => item.period === period); return row === undefined ? [] : [{ ...row, period }]; });
}

/** Invoices with the latest first. */
export const customerInvoices = (clientId: string, accountId: string, limit?: number) =>
  prisma.invoice.findMany({ where: { clientId, accountId }, orderBy: [{ invoiceDate: "desc" }, { externalId: "desc" }], ...(limit === undefined ? {} : { take: limit }) });
/** How many invoices and transactions an account has, for a card that lists only the latest. */
export async function historyCounts(clientId: string, accountId: string): Promise<{ invoices: number; transactions: number }> {
  const [invoices, transactions] = await Promise.all([prisma.invoice.count({ where: { clientId, accountId } }), prisma.accountTransaction.count({ where: { clientId, accountId } })]);
  return { invoices, transactions };
}
export const invoiceLines = (clientId: string, invoiceId: string) => prisma.invoiceLine.findMany({ where: { invoiceId, invoice: { clientId } }, orderBy: { position: "asc" } });
export const customerDocuments = (clientId: string, accountId: string) => prisma.accountDocument.findMany({ where: { clientId, accountId }, orderBy: [{ documentDate: "desc" }, { name: "asc" }] });

/** WaterFlex's word for a delivery that has been made; any other status is still to come. */
export const DELIVERED = "Delivered";
export const customerDeliveries = (clientId: string, accountId: string) =>
  prisma.delivery.findMany({ where: { clientId, accountId }, orderBy: [{ deliveryDate: "asc" }, { externalId: "asc" }], include: { lines: { orderBy: { position: "asc" } } } });

export const customerServices = (clientId: string, accountId: string) =>
  prisma.accountService.findMany({ where: { clientId, accountId }, orderBy: { externalId: "asc" }, include: { stops: { orderBy: { position: "asc" } } } });

const utcDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
/** The most of a history one page draws; its export has all of it. */
export const SHOWN_TRANSACTIONS = 500;
export const customerTransactions = (clientId: string, accountId: string, filter: HistoryFilter, limit?: number) => prisma.accountTransaction.findMany({
  where: { clientId, accountId, ...(filter.statement === null ? {} : { statementDate: utcDay(filter.statement) }), ...(filter.description === null ? {} : { description: filter.description }),
    transactionDate: { ...(filter.from === null ? {} : { gte: utcDay(filter.from) }), ...(filter.to === null ? {} : { lte: utcDay(filter.to) }) } },
  orderBy: [{ transactionDate: "desc" }, { externalId: "asc" }], ...(limit === undefined ? {} : { take: limit }) });
/** What the history can be narrowed to: the statements it was billed on, latest first, and its descriptions. */
export async function transactionChoices(clientId: string, accountId: string): Promise<{ statements: Date[]; descriptions: string[] }> {
  const [statements, descriptions] = await Promise.all([
    prisma.accountTransaction.findMany({ where: { clientId, accountId, statementDate: { not: null } }, distinct: ["statementDate"], orderBy: { statementDate: "desc" }, select: { statementDate: true } }),
    prisma.accountTransaction.findMany({ where: { clientId, accountId }, distinct: ["description"], orderBy: { description: "asc" }, select: { description: true } })]);
  return { statements: statements.flatMap(row => row.statementDate === null ? [] : [row.statementDate]), descriptions: descriptions.map(row => row.description) };
}

export const customerEquipment = (clientId: string, accountId: string) => prisma.equipment.findMany({ where: { clientId, accountId }, orderBy: [{ installedDate: "desc" }, { externalId: "asc" }] });
export const customerPrices = (clientId: string, accountId: string) =>
  prisma.accountPrice.findMany({ where: { clientId, accountId }, orderBy: { description: "asc" }, include: { breaks: { orderBy: { position: "asc" } } } });
export const customerDeposits = (clientId: string, accountId: string) => prisma.accountDeposit.findMany({ where: { clientId, accountId }, orderBy: { description: "asc" } });
export const customerCustomFields = (clientId: string, accountId: string) => prisma.accountCustomField.findMany({ where: { clientId, accountId }, orderBy: { externalId: "asc" } });
