import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { LiveData } from "@/app/portal/LiveChanges";
import { liveVersion } from "@/lib/liveVersion";
import { byOrder, CATEGORY_SELECT, categoryRef, type CategoryRef } from "@/lib/reasonCodeCategories";
import ReasonCodesEditor from "./ReasonCodesEditor";

export const dynamic = "force-dynamic";

export default async function ReasonCodesPage() {
  const clientId = (await activeClient()).id;
  // Read before the codes, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const [codes, categories] = await Promise.all([
    prisma.serviceCatalog.findMany({ where: { clientId }, orderBy: [{ active: "desc" }, { name: "asc" }, { code: "asc" }],
      select: { code: true, name: true, estDurationMin: true, bufferPct: true, active: true, categoryId: true, _count: { select: { qualifications: true } } } }),
    prisma.reasonCodeCategory.findMany({ where: { clientId }, select: CATEGORY_SELECT }),
  ]);
  return <>
    <LiveData topics={["reason_codes", "roster"]} version={version} />
    <ReasonCodesEditor categories={categories.map(categoryRef).filter((item): item is CategoryRef => item !== null).sort(byOrder)}
      codes={codes.map(({ _count, ...code }) => ({ ...code, qualifiedTechnicians: _count.qualifications }))} />
  </>;
}
