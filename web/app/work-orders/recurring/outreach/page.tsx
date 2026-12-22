import { MapPinOff } from "lucide-react";
import { activeClient } from "@/lib/activeClient";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { liveVersion } from "@/lib/liveVersion";
import { loadOutreach } from "@/lib/outreach";
import { DONE_WINDOWS, DUE_WINDOWS, OUTREACH_TABS } from "@/lib/outreachCore";
import { workOrderTypes } from "@/lib/recurringSeries";
import { LiveData } from "@/app/portal/LiveChanges";
import { EmptyState, PageHeader } from "@/app/portal/ui";
import RefreshAt from "../../outstanding/RefreshAt";
import RecurringTabs from "../RecurringTabs";
import Outreach from "./Outreach";

export const dynamic = "force-dynamic";

export default async function OutreachPage({ searchParams: query }: { searchParams: Promise<{ tab?: string | string[]; days?: string | string[] }> }) {
  const searchParams = await query, clientId = (await activeClient()).id;
  const tab = OUTREACH_TABS.find(item => item.key === searchParams.tab)?.key ?? "not-notified";
  const days = (tab === "completed" ? DONE_WINDOWS : DUE_WINDOWS).find(item => String(item) === searchParams.days) ?? 30;
  // Read before the outreach, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId), zone = await clientTimeZone(clientId);
  const [data, types] = zone === null ? [null, []] : await Promise.all([loadOutreach(clientId, zone, tab, days, new Date()), workOrderTypes(clientId)]);
  return <>
    <LiveData topics={["outreach", "schedule", "customers", "accounts", "reason_codes", "branches", "roster"]} version={version} />
    <PageHeader crumbs={["Work Orders", "Recurring", "Outreach"]} title="Recurring Work Orders" description="Tell customers that a recurring visit is due, follow up, and book it for them." />
    <RecurringTabs tab="outreach" />
    {data === null ? <EmptyState icon={MapPinOff} title="No Branch Is Set Up Yet">Add a depot under Branches to see recurring outreach here.</EmptyState>
      : <><RefreshAt at={data.changesAt} /><Outreach key={`${tab}-${clientId}`} data={data} types={types} /></>}
  </>;
}
