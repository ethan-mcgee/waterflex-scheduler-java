import type { ReactNode } from "react";
import { bookingTestsEnabled } from "@/lib/bookingTestAccess";
import { activeClientAndList } from "@/lib/activeClient";
import { clientMapView } from "@/lib/clientMapView";
import PortalShell from "./portal/PortalShell";

/** Every page's frame: the portal shell, given the active client, where its maps come from and whether booking tests are shown. */
export default async function AppShell({ children }: { children: ReactNode }) {
  const { active, clients } = await activeClientAndList();
  const mapView = await clientMapView(active.id);
  return <PortalShell clients={clients} activeClientId={active.id} showBookingTests={bookingTestsEnabled()} mapView={mapView}>{children}</PortalShell>;
}
