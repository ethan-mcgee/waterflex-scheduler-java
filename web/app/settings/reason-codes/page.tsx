import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { PageHeader } from "@/app/portal/ui";
import { LiveData } from "@/app/portal/LiveChanges";
import { liveVersion } from "@/lib/liveVersion";
import ReasonCodesEditor from "./ReasonCodesEditor";

export const dynamic = "force-dynamic";

export default async function ReasonCodesPage() {
  const clientId = (await activeClient()).id;
  // Read before the codes, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const codes = await prisma.serviceCatalog.findMany({ where: { clientId },
    orderBy: [{ active: "desc" }, { name: "asc" }],
    select: { code: true, name: true, estDurationMin: true, bufferPct: true, active: true, _count: { select: { qualifications: true } } },
  });
  return <>
    <LiveData topics={["reason_codes", "roster"]} version={version} />
    <PageHeader crumbs={["Settings", "Reason Codes"]} title="Reason Codes"
      description="WaterFlex's complaint codes. Their minutes and buffer suggest a work order's time allotted, and a work order's first code decides which technicians are qualified. Codes that start with the same character (R01 and R11) are one group: one color on the schedule and one qualification, so a new code is given to the technicians qualified for its group. Each client has its own." />
    <ReasonCodesEditor codes={codes.map(code => ({ code: code.code, name: code.name, estDurationMin: code.estDurationMin, bufferPct: code.bufferPct,
      active: code.active, qualifiedTechnicians: code._count.qualifications }))} />
  </>;
}
