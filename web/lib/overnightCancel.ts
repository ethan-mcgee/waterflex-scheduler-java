import { overnightRunCancelled, overnightRunEnded, readResponse, type OvernightRun } from "./contracts";
import { portalFetch } from "./portalFetch";

/**
 * Asks the portal to cancel an overnight run that is waiting or going, with the day the scheduler is calculating; days
 * already optimized stay for review. `ended` is true when the run was over before this, and there was nothing to cancel.
 */
export async function cancelOvernightRun(runId: string): Promise<{ run: OvernightRun; ended: boolean }> {
  const response = await portalFetch("/api/clients/overnight/run/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId }) });
  if (response.status === 409) return { run: overnightRunEnded.parse(await response.json()).run, ended: true };
  return { run: (await readResponse(response, overnightRunCancelled)).run, ended: false };
}
