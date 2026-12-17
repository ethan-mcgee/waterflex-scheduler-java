import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { PageHeader } from "@/app/portal/ui";
import ReasonCodesEditor from "./ReasonCodesEditor";

export const dynamic = "force-dynamic";

export default async function ReasonCodesPage() {
  const clientId = (await activeClient()).id;
  const codes = await prisma.serviceCatalog.findMany({ where: { clientId },
    orderBy: [{ active: "desc" }, { name: "asc" }],
    select: { code: true, name: true, estDurationMin: true, bufferPct: true, active: true, _count: { select: { qualifications: true } } },
  });
  return <>
    <PageHeader crumbs={["Settings", "Reason codes"]} title="Reason codes"
      description="WaterFlex's complaint codes. Their minutes and buffer suggest a work order's time allotted, and a work order's first code decides which technicians are qualified. Codes that start with the same character (R01 and R11) are one group: one color on the schedule and one qualification, so a new code is given to the technicians qualified for its group. Each client has its own." />
    <ReasonCodesEditor codes={codes.map(code => ({ code: code.code, name: code.name, estDurationMin: code.estDurationMin, bufferPct: code.bufferPct,
      active: code.active, qualifiedTechnicians: code._count.qualifications }))} />
  </>;
}
