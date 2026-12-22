import { activeClient } from "@/lib/activeClient";
import { liveVersion } from "@/lib/liveVersion";
import { recurringCodes, workOrderTypes } from "@/lib/recurringSeries";
import { recurringTemplates } from "@/lib/recurringTemplates";
import { LiveData } from "@/app/portal/LiveChanges";
import RecurringTemplates from "./RecurringTemplates";

export const dynamic = "force-dynamic";

export default async function RecurringTemplatesPage() {
  const clientId = (await activeClient()).id;
  // Read before the templates, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const [templates, codes, types] = await Promise.all([recurringTemplates(clientId), recurringCodes(clientId), workOrderTypes(clientId)]);
  return <>
    <LiveData topics={["outreach", "schedule", "accounts", "reason_codes"]} version={version} />
    <RecurringTemplates templates={templates} codes={codes} types={types} />
  </>;
}
