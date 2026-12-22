import { MapPinOff } from "lucide-react";
import { activeClient } from "@/lib/activeClient";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { liveVersion } from "@/lib/liveVersion";
import { loadOutreach } from "@/lib/outreach";
import { OUTREACH_TABS, windowOf } from "@/lib/outreachCore";
import { LiveData } from "@/app/portal/LiveChanges";
import { Button, EmptyState, PageHeader } from "@/app/portal/ui";
import RefreshAt from "../outstanding/RefreshAt";
import Outreach from "./Outreach";

export const dynamic = "force-dynamic";

/** The due visits of every recurring work order, by how far each customer is with booking theirs. */
export default async function RecurringWorkOrdersPage({ searchParams: query }: { searchParams: Promise<{ tab?: string | string[]; days?: string | string[] }> }) {
  const searchParams = await query, clientId = (await activeClient()).id;
  const tab = OUTREACH_TABS.find(item => item.key === searchParams.tab)?.key ?? "not-notified", days = windowOf(tab, typeof searchParams.days === "string" ? searchParams.days : null);
  // Read before the visits, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId), zone = await clientTimeZone(clientId);
  const data = zone === null ? null : await loadOutreach(clientId, zone, tab, days, new Date());
  return <>
    <LiveData topics={["outreach", "schedule", "customers", "accounts", "reason_codes", "branches", "roster"]} version={version} />
    <PageHeader crumbs={["Work Orders", "Recurring"]} title="Recurring Work Orders" actions={<Button variant="outlined" href="/work-orders/recurring/templates">View Templates</Button>} />
    {data === null ? <EmptyState icon={MapPinOff} title="No Branch Is Set Up Yet">Add a depot under Branches to see recurring work orders here.</EmptyState>
      : <><RefreshAt at={data.changesAt} /><Outreach key={`${tab}-${clientId}`} data={data} /></>}
  </>;
}
