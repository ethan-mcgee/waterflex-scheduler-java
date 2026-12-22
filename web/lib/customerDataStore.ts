import type { Prisma, PrismaClient } from "@prisma/client";
import type { CustomerKind, CustomerRow } from "./customerImportCore";
import type { ImportProblem } from "./waterflexImportCore";

/**
 * Writing customer data, whoever it comes from: scripts/import-customer-data.ts and the Omaha demo both store their
 * rows here. A row the client already has from the same source is updated and any other is added. Nothing is deleted,
 * except that the lines of a record are replaced together, as a line has no name of its own.
 *
 * Rows go in batches, and the note that the kind was imported comes last. A run that fails partway can be repeated, and
 * until it finishes the pages go on saying what they said before it.
 */

const BATCH = 200;
const TIMEOUT = { timeout: 60_000 };

type Tx = Prisma.TransactionClient;
type Row<K extends CustomerKind> = { line: number; row: CustomerRow<K> };
export interface Target { clientId: string; source: string; importedAt: Date }
export interface StoredData { stored: number; problems: ImportProblem[] }

const batches = <T,>(items: readonly T[]) => Array.from({ length: Math.ceil(items.length / BATCH) }, (_, index) => items.slice(index * BATCH, (index + 1) * BATCH));

/** Each kind's writer, which knows that kind's columns. */
type Writers = { [K in CustomerKind]: (rows: readonly Row<K>[]) => Promise<unknown> };

export async function storeCustomerData<K extends CustomerKind>(db: PrismaClient, target: Target, kind: K, rows: readonly Row<K>[]): Promise<StoredData> {
  const { clientId, source, importedAt } = target;
  const problems: ImportProblem[] = [];
  let stored = 0;

  /** Writes the rows that belong to something the client has (`ids`, by its number); the others are problems. */
  async function each<R>(rows: readonly { line: number; row: R }[], ids: ReadonlyMap<string, string>, numberOf: (row: R) => string, what: string, write: (tx: Tx, id: string, row: R) => Promise<unknown>) {
    const known = rows.flatMap(({ line, row }) => {
      const id = ids.get(numberOf(row));
      if (id === undefined) { problems.push({ line, message: `This client has no ${what} ${numberOf(row)}` }); return []; }
      return [{ id, row }];
    });
    for (const batch of batches(known)) await db.$transaction(async tx => { for (const { id, row } of batch) await write(tx, id, row); }, TIMEOUT);
    stored += known.length;
  }
  const accounts = async () => new Map((await db.account.findMany({ where: { clientId }, select: { id: true, accountNumber: true } })).map(row => [row.accountNumber, row.id]));
  const byAccount = async <R extends { accountNumber: string }>(rows: readonly { line: number; row: R }[], write: (tx: Tx, accountId: string, row: Omit<R, "accountNumber">) => Promise<unknown>) =>
    each(rows, await accounts(), row => row.accountNumber, "account", (tx, id, { accountNumber: _, ...row }) => write(tx, id, row));

  /** Replaces the lines of every record the rows name, numbered in the order the rows come. */
  async function lines<R extends { parentId: string }>(rows: readonly { line: number; row: R }[], parents: readonly { id: string; externalId: string }[], what: string,
    replace: (tx: Tx, parentId: string, lines: (Omit<R, "parentId"> & { position: number })[]) => Promise<unknown>) {
    const ids = new Map(parents.map(parent => [parent.externalId, parent.id]));
    const grouped = new Map<string, { line: number; rows: R[] }>();
    for (const { line, row } of rows) {
      if (!ids.has(row.parentId)) { problems.push({ line, message: `This client has no ${what} ${row.parentId}` }); continue; }
      const group = grouped.get(row.parentId) ?? { line, rows: [] };
      group.rows.push(row);
      grouped.set(row.parentId, group);
    }
    await each([...grouped].map(([parentId, group]) => ({ line: group.line, row: { parentId, rows: group.rows } })), ids, group => group.parentId, what, (tx, id, group) =>
      replace(tx, id, group.rows.map(({ parentId: _, ...row }, index) => ({ ...row, position: index + 1 }))));
    stored += rows.filter(({ row }) => ids.has(row.parentId)).length - grouped.size;
  }
  const mine = { where: { clientId, source }, select: { id: true, externalId: true } } as const;
  const key = (externalId: string) => ({ clientId_source_externalId: { clientId, source, externalId } });

  const writers: Writers = {
    // An active flag the file does not give leaves a new product on sale and a known one as it was.
    products: async products => {
      for (const batch of batches(products)) await db.$transaction(async tx => { for (const { row: { active, ...row } } of batch) {
        const fields = { ...row, ...(active === null ? {} : { active }) };
        await tx.product.upsert({ where: key(row.externalId), create: { clientId, source, ...fields }, update: fields });
      } }, TIMEOUT);
      stored += products.length;
    },
    billing: rows => byAccount(rows, (tx, accountId, row) => tx.accountBilling.upsert({ where: { accountId }, create: { clientId, accountId, source, ...row }, update: { source, ...row } })),
    balances: rows => byAccount(rows, (tx, accountId, row) => tx.accountBalance.upsert({ where: { accountId_period: { accountId, period: row.period } },
      create: { clientId, accountId, source, ...row }, update: { source, ...row } })),
    invoices: rows => byAccount(rows, (tx, accountId, row) => tx.invoice.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    documents: rows => byAccount(rows, (tx, accountId, row) => tx.accountDocument.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    deliveries: rows => byAccount(rows, (tx, accountId, row) => tx.delivery.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    services: rows => byAccount(rows, (tx, accountId, row) => tx.accountService.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    transactions: rows => byAccount(rows, (tx, accountId, row) => tx.accountTransaction.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    equipment: rows => byAccount(rows, (tx, accountId, row) => tx.equipment.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    prices: rows => byAccount(rows, (tx, accountId, row) => tx.accountPrice.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    deposits: rows => byAccount(rows, (tx, accountId, row) => tx.accountDeposit.upsert({ where: key(row.externalId), create: { clientId, accountId, source, ...row }, update: { accountId, ...row } })),
    "custom-fields": rows => byAccount(rows, (tx, accountId, row) => tx.accountCustomField.upsert({ where: { accountId_externalId: { accountId, externalId: row.externalId } },
      create: { clientId, accountId, source, ...row }, update: { source, ...row } })),
    "invoice-lines": async rows => lines(rows, await db.invoice.findMany(mine), "invoice", async (tx, invoiceId, parts) => {
      await tx.invoiceLine.deleteMany({ where: { invoiceId } }); await tx.invoiceLine.createMany({ data: parts.map(row => ({ invoiceId, ...row })) }); }),
    "delivery-lines": async rows => lines(rows, await db.delivery.findMany(mine), "delivery", async (tx, deliveryId, parts) => {
      await tx.deliveryLine.deleteMany({ where: { deliveryId } }); await tx.deliveryLine.createMany({ data: parts.map(row => ({ deliveryId, ...row })) }); }),
    "service-stops": async rows => lines(rows, await db.accountService.findMany(mine), "service", async (tx, serviceId, parts) => {
      await tx.accountServiceStop.deleteMany({ where: { serviceId } }); await tx.accountServiceStop.createMany({ data: parts.map(row => ({ serviceId, ...row })) }); }),
    "price-breaks": async rows => lines(rows, await db.accountPrice.findMany(mine), "price", async (tx, priceId, parts) => {
      await tx.accountPriceBreak.deleteMany({ where: { priceId } }); await tx.accountPriceBreak.createMany({ data: parts.map(row => ({ priceId, ...row })) }); }),
  };
  await writers[kind](rows);
  const imported = { source, rowCount: stored, importedAt };
  await db.customerDataImport.upsert({ where: { clientId_kind: { clientId, kind } }, create: { clientId, kind, ...imported }, update: imported });
  return { stored, problems: problems.sort((a, b) => a.line - b.line) };
}
