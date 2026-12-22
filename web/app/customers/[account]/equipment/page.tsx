import Link from "next/link";
import { LayoutGrid, Rows3, Wrench } from "lucide-react";
import { customerEquipment, customerServices, importedKinds } from "@/lib/customerData";
import { customerHref } from "@/lib/customerSections";
import { SegmentedToggle } from "@/app/portal/ui";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import { Day, Fact, Facts, NothingPage, Words } from "../../values";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerEquipmentPage({ params, searchParams }: { params: Promise<{ account: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const [imported, equipment, services, { view }] = await Promise.all([importedKinds(clientId), customerEquipment(clientId, customer.id), customerServices(clientId, customer.id), searchParams]);
  const here = customerHref(customer.accountNumber, "equipment"), table = view === "table";
  /** The service the equipment belongs to by what it is, or by its number when WaterFlex gave no more than that. */
  const service = (number: string | null) => {
    const known = services.find(row => row.externalId === number);
    return known === undefined ? <Words value={number} /> : <Link href={`${customerHref(customer.accountNumber, "services")}?service=${encodeURIComponent(known.externalId)}`} title={`Service ${known.externalId}`}>{known.description ?? known.externalId}</Link>;
  };
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Equipment" actions={equipment.length > 0 && <span className={styles.iconToggle}><SegmentedToggle label="Equipment view" selected={table ? "table" : "cards"}
      items={[{ key: "cards", label: "Cards", icon: LayoutGrid, href: here }, { key: "table", label: "Table", icon: Rows3, href: `${here}?view=table` }]} /></span>} />
    {equipment.length === 0 ? <NothingPage kind="equipment" imported={imported} none="No Equipment" /> : table ? <div className={styles.tablePanel}><table className={styles.table}>
      <thead><tr>{["Serial Number", "Service", "Owner", "Installed", "Description", "Location", "Condition", "Warranty", "Extended Warranty", "Vendor Invoice"].map(name => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{equipment.map(row => <tr key={row.id} data-equipment={row.externalId}><td><Words value={row.serialNumber} /></td><td>{service(row.serviceNumber)}</td><td><Words value={row.owner} /></td><td><Day value={row.installedDate} /></td><td>{row.description}</td>
        <td><Words value={row.location} /></td><td><Words value={row.condition} /></td><td><Day value={row.warrantyDate} /></td><td><Day value={row.extendedWarrantyDate} /></td><td><Words value={row.vendorInvoiceNumber} /></td></tr>)}</tbody></table></div>
      : <div className={styles.equipmentCards}>{equipment.map(row => <article key={row.id} className={styles.panel} data-equipment={row.externalId}>
        <div className={styles.equipmentMark}><Wrench size={28} aria-hidden /></div>
        <div className={styles.equipmentBody}>
          <p className={styles.quiet}>{row.owner === null ? "Owner not given" : `Owned by ${row.owner}`} · {row.installedDate === null ? "Install date not given" : <>Installed <Day value={row.installedDate} /></>}</p>
          <h2>{row.description} {row.serialNumber === null ? <small className={styles.quiet}>No serial number given</small> : <><span className="sr-only">, serial number </span>{row.serialNumber}</>}</h2>
          <Facts><Fact label="Warranty Expiration"><Day value={row.warrantyDate} /></Fact><Fact label="Service">{service(row.serviceNumber)}</Fact><Fact label="Condition"><Words value={row.condition} /></Fact><Fact label="Extended Warranty"><Day value={row.extendedWarrantyDate} /></Fact>
            <Fact label="Vendor Invoice Number"><Words value={row.vendorInvoiceNumber} /></Fact><Fact label="Location"><Words value={row.location} /></Fact></Facts>
        </div>
      </article>)}</div>}
  </>;
}
