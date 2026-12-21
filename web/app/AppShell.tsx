import type { ReactNode } from "react";
import { bookingTestsEnabled } from "@/lib/bookingTestAccess";
import { activeClientAndList } from "@/lib/activeClient";
import { clientMapView } from "@/lib/clientMapView";
import { plansToReview } from "@/lib/overnightReview";
import PortalShell from "./portal/PortalShell";

/**
 * How many of the client's overnight plans wait for a decision, or null when they cannot be read. A stored plan that
 * fails its checks stops the Optimize page, which says why; it must not stop every other page, so the frame is told
 * the count is not known and marks the Optimize link to say so.
 */
async function waitingPlans(clientId: string): Promise<number | null> {
  try {
    return await plansToReview(clientId, new Date());
  } catch (error) {
    console.error("Overnight plans to review unavailable", clientId, error);
    return null;
  }
}

/**
 * Every page's frame: the portal shell, given the active client, where its maps come from, whether booking tests are
 * shown and how many overnight plans wait for a decision.
 */
export default async function AppShell({ children }: { children: ReactNode }) {
  const { active, clients } = await activeClientAndList();
  const mapView = await clientMapView(active.id);
  const toReview = await waitingPlans(active.id);
  return <PortalShell clients={clients} activeClientId={active.id} showBookingTests={bookingTestsEnabled()} mapView={mapView} plansToReview={toReview}>{children}</PortalShell>;
}
