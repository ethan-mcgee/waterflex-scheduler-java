import { activeClient } from "@/lib/activeClient";
import { toView } from "@/lib/clientSettings";
import { loadSolverSettings } from "@/lib/clientSettingsStore";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { todayInTz } from "@/lib/date";
import { liveVersion } from "@/lib/liveVersion";
import { lunchRuleState } from "@/lib/lunchRuleChange";
import { overnightTab } from "@/lib/overnight";
import { timeZoneName } from "@/lib/timeZone";
import { LiveData } from "@/app/portal/LiveChanges";
import OptimizerSettings from "./OptimizerSettings";

export const dynamic = "force-dynamic";

export default async function OptimizerSettingsPage() {
  const client = await activeClient();
  // Read before the settings, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(client.id);
  const stored = await loadSolverSettings(client.id);
  // The client's clock comes from its main branch; without a branch there is none yet.
  const zone = await clientTimeZone(client.id);
  // A lunch and an overnight run need the client's settings and a branch; until then their tabs say which is missing.
  const ready = stored !== null && zone !== null, lunch = ready ? await lunchRuleState(client.id) : null, overnight = ready ? await overnightTab(client.id) : null, now = new Date();
  // Keyed by client, so switching clients starts a fresh form instead of carrying edits across.
  // Branches decide the client's clock, which the lunch rule and the run time are in.
  return <>
    <LiveData topics={["settings", "branches"]} version={version} />
    <OptimizerSettings key={client.id} view={stored === null ? null : toView(stored)} timeZone={zone} zoneName={zone === null ? null : timeZoneName(zone)} now={now.toISOString()} today={zone === null ? null : todayInTz(zone, now)}
      lunchRule={lunch} overnight={overnight} />
  </>;
}
