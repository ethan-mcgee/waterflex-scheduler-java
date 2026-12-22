/** The kinds of service WaterFlex sells an account, as the database names them and as they are shown. */
export const SERVICE_TYPES = { DELIVERY: "Delivery", RENTAL: "Rental", CONTRACT: "Contract Sales", DELIVERY_RENTAL: "Delivery & Rental" } as const;
export type ServiceType = keyof typeof SERVICE_TYPES;

export function serviceType(stored: string): ServiceType {
  if (stored === "DELIVERY" || stored === "RENTAL" || stored === "CONTRACT" || stored === "DELIVERY_RENTAL") return stored;
  throw new Error(`Unknown service type ${stored}`);
}
