import { activeClient } from "@/lib/activeClient";
import { toView } from "@/lib/clientSettings";
import { loadSolverSettings } from "@/lib/clientSettingsStore";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { todayInTz } from "@/lib/date";
import { liveVersion } from "@/lib/liveVersion";
import { lunchRuleState } from "@/lib/lunchRuleChange";
import { loadRunMinutes } from "@/lib/overnight";
import { timeOf } from "@/lib/overnightCore";
import { timeZoneName } from "@/lib/timeZone";
import { LiveData } from "@/app/portal/LiveChanges";
import LunchRuleSettings from "./LunchRuleSettings";
import OptimizerSettings from "./OptimizerSettings";
import OvernightSettings from "./OvernightSettings";
import styles from "./settings.module.css";

export const dynamic = "force-dynamic";

export default async function OptimizerSettingsPage() {
  const client = await activeClient();
  // Read before the settings, so a change made between the two reads reloads the page once rather than being missed.
  const version = await liveVersion(client.id);
  const stored = await loadSolverSettings(client.id);
  const overnight = (await loadRunMinutes(client.id)).map(timeOf);
  // The client's clock comes from its main branch; without a branch there is none yet.
  const zone = await clientTimeZone(client.id);
  const zoneLabel = zone === null ? null : `${timeZoneName(zone)} (${zone})`;
  // The dated lunch rule exists once the client has settings and a branch; until then the section says which is missing.
  const lunch = stored === null || zone === null ? null : await lunchRuleState(client.id);
  // Keyed by client, so switching clients starts a fresh form instead of carrying edits across.
  // Branches decide the client's clock, which the lunch rule and run times are shown in.
  return <>
    <LiveData topics={["settings", "branches"]} version={version} />
    <OptimizerSettings key={client.id} view={stored === null ? null : toView(stored)} timeZone={zone} today={zone === null ? null : todayInTz(zone)}
      lunch={<div className={styles.page}><LunchRuleSettings initial={lunch} missing={stored === null ? "SETTINGS" : "BRANCH"} /></div>}
      overnight={<div className={styles.page}><OvernightSettings initialTimes={overnight} zoneLabel={zoneLabel} /></div>} />
  </>;
}
