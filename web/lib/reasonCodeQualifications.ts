import type { Prisma, PrismaClient } from "@prisma/client";
import { missingQualifications } from "./reasonCodeCategories";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Held to the end of the transaction by every write that changes a client's categories, which category a code is in, or
 * who is qualified, so each reads the catalog the last one left and a technician always holds whole categories.
 */
export async function lockQualifications(tx: Prisma.TransactionClient, clientId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`qualifications:${clientId}`}))`;
}

/** The client's whole catalog, retired codes included, with each code's category. */
export const catalogCodes = (db: Db, clientId: string) => db.serviceCatalog.findMany({ where: { clientId }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, categoryId: true } });

/** Which of the client's technicians hold which of its codes. */
export const heldQualifications = (db: Db, clientId: string) =>
  db.technicianQualification.findMany({ where: { technician: { clientId }, service: { clientId } }, select: { technicianId: true, serviceId: true } });

/**
 * Gives each of the client's technicians the rest of every category it holds part of, so a code added to a category (in
 * Settings or by an import) reaches the technicians qualified for it. Returns how many were added.
 */
export async function closeQualifications(tx: Prisma.TransactionClient, clientId: string): Promise<number> {
  const [catalog, held] = await Promise.all([catalogCodes(tx, clientId), heldQualifications(tx, clientId)]);
  const missing = missingQualifications(catalog, held);
  if (missing.length === 0) return 0;
  return (await tx.technicianQualification.createMany({ data: missing, skipDuplicates: true })).count;
}
