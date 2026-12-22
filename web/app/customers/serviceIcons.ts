import { FileText } from "lucide-react";
import { DeliveryIcon, DeliveryRentalIcon, RentalIcon, type PortalIcon } from "@/app/portal/icons/icons";
import type { ServiceType } from "@/lib/customerServicesCore";

/** Each kind of service's mark, on the board and on the Services page. */
export const SERVICE_ICONS: Readonly<Record<ServiceType, PortalIcon>> = { DELIVERY: DeliveryIcon, RENTAL: RentalIcon, CONTRACT: FileText, DELIVERY_RENTAL: DeliveryRentalIcon };
