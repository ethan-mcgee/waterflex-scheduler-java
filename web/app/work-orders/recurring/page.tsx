import { MapPinOff } from "lucide-react";
import { activeClient } from "@/lib/activeClient";
import { loadDemand } from "@/lib/recurringDemand";
import { EmptyState, PageHeader } from "@/app/portal/ui";
import RecurringDemand from "./RecurringDemand";
import RecurringTabs from "./RecurringTabs";
import { LiveData } from "@/app/portal/LiveChanges";
import { liveVersion } from "@/lib/liveVersion";

export const dynamic = "force-dynamic";

export default async function RecurringWorkOrdersPage({ searchParams: query }: { searchParams: Promise<{ tab?: string | string[]; template?: string | string[] }> }) {
  const searchParams = await query;
  const tab = searchParams.tab === "list" ? "list" : "demand", template = typeof searchParams.template === "string" ? searchParams.template : "";
  const clientId = (await activeClient()).id;
  // Read before the demand, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const data = await loadDemand(clientId);
  const live = <LiveData topics={["schedule", "roster", "branches", "settings", "reason_codes", "time_off", "accounts", "outreach"]} version={version} />;
  const header = <PageHeader crumbs={["Work Orders", "Recurring"]} title="Recurring Work Orders"
    description="Customers' recurring services by branch and week, against the free time technicians have. Reserved times are planning marks: the scheduler sees a visit once its work order is placed on the calendar." />;
  if (data === null) return <>
    {live}
    {header}
    <RecurringTabs tab={tab} />
    <EmptyState icon={MapPinOff} title="No branch is set up yet">Add a depot under Branches to see recurring demand here.</EmptyState>
  </>;
  return <>
    {live}
    {header}
    <RecurringDemand data={data} tab={tab} template={template} key={template} />
  </>;
}
