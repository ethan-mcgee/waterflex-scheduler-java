import { FileText, RefreshCw, Truck, type LucideIcon } from "lucide-react";
import type { ServiceType } from "@/lib/customerServicesCore";

/** Each kind of service's mark, on the board and on the Services page. */
export const SERVICE_ICONS: Readonly<Record<ServiceType, LucideIcon>> = { DELIVERY: Truck, RENTAL: RefreshCw, CONTRACT: FileText, DELIVERY_RENTAL: Truck };
