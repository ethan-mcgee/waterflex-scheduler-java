import { prisma } from "./prisma";
import { REASON_CODE_SELECT, reasonCodeRef } from "./reasonCodeCategories";

/** The reason codes a new work order can have: the client's active ones, with what suggests a time and their category. */
export async function reasonCodeOptions(clientId: string) {
  const rows = await prisma.serviceCatalog.findMany({ where: { clientId, active: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { ...REASON_CODE_SELECT, estDurationMin: true, bufferPct: true } });
  return rows.map(({ estDurationMin, bufferPct, ...row }) => ({ ...reasonCodeRef(row), estDurationMin, bufferPct }));
}
