import type { ReactNode } from "react";
import { bookingTestsEnabled } from "@/lib/bookingTestAccess";
import { activeClientAndList } from "@/lib/activeClient";
import { clientMapView } from "@/lib/clientMapView";
import { overnightGlanceOrUnread } from "@/lib/overnightReview";
import PortalShell from "./portal/PortalShell";

/**
 * Every page's frame: the portal shell, given the active client, where its maps come from, whether booking tests are
 * shown, and how many overnight plans wait for a decision with the version an open page checks them by.
 */
export default async function AppShell({ children }: { children: ReactNode }) {
  const { active, clients } = await activeClientAndList();
  const mapView = await clientMapView(active.id);
  const overnight = await overnightGlanceOrUnread(active.id, new Date());
  return <PortalShell clients={clients} activeClientId={active.id} showBookingTests={bookingTestsEnabled()} mapView={mapView}
    plansToReview={overnight.toReview} overnightVersion={overnight.version}>{children}</PortalShell>;
}
