import { MapPinOff } from "lucide-react";
import { customersNear, NEIGHBOUR_KINDS } from "@/lib/accountLookup";
import { importedKinds } from "@/lib/customerData";
import { EmptyState } from "@/app/portal/ui";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, customerName, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import NeighbourMap from "./NeighbourMap";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

/** How far a neighbour may be, and how many the map draws before it stops being readable. */
const NEAR_MILES = 1, NEAR_LIMIT = 100;

export default async function CustomerMapPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const near = customer.location === null ? null : await customersNear(clientId, customer.id, customer.location, NEAR_MILES, NEAR_LIMIT);
  const imported = await importedKinds(clientId);
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Maps" />
    {customer.location === null || near === null
      ? <EmptyState icon={MapPinOff} title="No Location">WaterFlex has no coordinates for this account, so it cannot be shown on a map.</EmptyState>
      : <NeighbourMap pin={customer.location} label={`Map of ${customerName(customer)}'s address`} customers={near.customers} more={near.more} miles={NEAR_MILES} kinds={NEIGHBOUR_KINDS.filter(kind => imported.has(kind === "EQUIPMENT" ? "equipment" : "services"))}
          address={<div className={styles.panel}><h2>Customer Address</h2><p>{customer.line1}{customer.line2 !== null && `, ${customer.line2}`}<br />{customer.city}, {customer.state} {customer.postalCode}</p></div>} />}
  </>;
}
