import { activeClient } from "@/lib/activeClient";
import { toView } from "@/lib/clientSettings";
import { loadSolverSettings } from "@/lib/clientSettingsStore";
import { loadRunMinutes } from "@/lib/overnight";
import { timeOf } from "@/lib/overnightCore";
import SolverSettingsForm from "./SolverSettingsForm";
import OvernightSettings from "./OvernightSettings";
import LunchRuleSettings from "./LunchRuleSettings";
import { lunchRuleState } from "@/lib/lunchRuleChange";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { timeZoneName } from "@/lib/timeZone";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const client = await activeClient();
  const stored = await loadSolverSettings(client.id);
  const overnight = (await loadRunMinutes(client.id)).map(timeOf);
  // The client's clock comes from its main branch; without a branch there is none yet.
  const zone = await clientTimeZone(client.id);
  const zoneLabel = zone === null ? null : `${timeZoneName(zone)} (${zone})`;
  // The dated lunch rule exists once the client has settings and a branch; until then the section says which is missing.
  const lunch = stored === null || zone === null ? null : await lunchRuleState(client.id);
  // Keyed by client, so switching clients starts a fresh form instead of carrying edits across.
  return <SolverSettingsForm key={client.id} clientName={client.name} initial={stored === null ? null : toView(stored)}
    lunch={<LunchRuleSettings key={`${client.id}-lunch`} initial={lunch} missing={stored === null ? "SETTINGS" : "BRANCH"} />}
    overnight={<OvernightSettings key={`${client.id}-overnight`} initialTimes={overnight} zoneLabel={zoneLabel} />} />;
}
