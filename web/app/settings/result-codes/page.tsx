import { prisma } from "@/lib/prisma";
import { activeClient } from "@/lib/activeClient";
import { PageHeader } from "@/app/portal/ui";
import { LiveData } from "@/app/portal/LiveChanges";
import { liveVersion } from "@/lib/liveVersion";
import ResultCodesEditor from "./ResultCodesEditor";

export const dynamic = "force-dynamic";

export default async function ResultCodesPage() {
  const clientId = (await activeClient()).id;
  // Read before the codes, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const codes = await prisma.resultCode.findMany({ where: { clientId }, orderBy: [{ active: "desc" }, { name: "asc" }, { code: "asc" }],
    select: { code: true, name: true, active: true, _count: { select: { results: true } } } });
  return <>
    <LiveData topics={["reason_codes", "customers"]} version={version} />
    <PageHeader crumbs={["Settings", "Result Codes"]} title="Result Codes"
      description="What a visit ended in, chosen when an outstanding work order is reviewed. A work order takes one to three of them. A retired code is no longer offered, and the work orders that have it keep it. Each client has its own." />
    <ResultCodesEditor codes={codes.map(code => ({ code: code.code, name: code.name, active: code.active, workOrders: code._count.results }))} />
  </>;
}
