import type { Prisma, PrismaClient } from "@prisma/client";
import { missingGroupQualifications } from "./reasonCodeGroups";

/**
 * Gives each of the client's technicians the rest of every reason code group it holds part of, so a code added to a
 * group (in Settings or by an import) reaches the technicians qualified for the group. Returns how many were added.
 */
export async function closeGroupQualifications(db: PrismaClient | Prisma.TransactionClient, clientId: string): Promise<number> {
  const [catalog, held] = await Promise.all([
    db.serviceCatalog.findMany({ where: { clientId }, select: { id: true, code: true } }),
    db.technicianQualification.findMany({ where: { technician: { clientId }, service: { clientId } }, select: { technicianId: true, serviceId: true } }),
  ]);
  const missing = missingGroupQualifications(catalog, held);
  if (missing.length === 0) return 0;
  return (await db.technicianQualification.createMany({ data: missing, skipDuplicates: true })).count;
}
