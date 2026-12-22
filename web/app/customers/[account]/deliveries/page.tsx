import Link from "next/link";
import { todayInTz } from "@/lib/date";
import { customerBilling, customerDeliveries, customerInvoices, DELIVERED, importedKinds } from "@/lib/customerData";
import { dayOf, dueText } from "@/lib/customerDataCore";
import { deliveryChoices } from "@/lib/customerDeliveries";
import { customerHref } from "@/lib/customerSections";
import { PORTAL_SOURCE } from "@/lib/deliveryCore";
import CustomerLive from "@/app/customers/CustomerLive";
import { AddDeliveryButton, RemoveDeliveryButton } from "../../AddDelivery";
import { CUSTOMER_TOPICS, customerName, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import { Cash, Day, DeliveryTotal, Fact, Facts, NothingPage, Quantity, UnitPrice, Words } from "../../values";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

type Delivery = Awaited<ReturnType<typeof customerDeliveries>>[number];

/** A line's tax or total. The portal does not know the tax on a delivery added here, which is not the same as an import that left it out. */
const LineAmount = ({ value, portal }: { value: Delivery["lines"][number]["tax"]; portal: boolean }) => value === null && portal ? <span className={styles.quiet}>Not Known</span> : <Cash value={value} />;

function Lines({ delivery, imported }: { delivery: Delivery; imported: boolean }) {
  const portal = delivery.source === PORTAL_SOURCE;
  return delivery.lines.length === 0 ? <p className={styles.quiet}>{imported ? "This delivery has no products." : "Delivery items have not been imported for this dealership yet."}</p> : <><h4 className={styles.productsHead}>Delivered Products</h4><table className={`${styles.table} ${styles.bordered}`}>
    <thead><tr><th className={styles.number}>Quantity</th><th>Description</th>{["Unit Price", "Extended Price", "Tax", "Total"].map(name => <th key={name} className={styles.number}>{name}</th>)}</tr></thead>
    <tbody>{delivery.lines.map(line => <tr key={line.position}><td className={styles.number}><Quantity value={line.quantity} /></td><td>{line.description}</td><td className={styles.number}><UnitPrice value={line.unitPrice} /></td>
      <td className={styles.number}><Cash value={line.extendedPrice} /></td><td className={styles.number}><LineAmount value={line.tax} portal={portal} /></td><td className={styles.number}><LineAmount value={line.total} portal={portal} /></td></tr>)}</tbody></table></>;
}

export default async function CustomerDeliveriesPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version, zone } = opened;
  const [imported, deliveries, billing, invoices, choices] = await Promise.all([importedKinds(clientId), customerDeliveries(clientId, customer.id), customerBilling(clientId, customer.id), customerInvoices(clientId, customer.id), deliveryChoices(clientId, customer.id)]);
  const today = todayInTz(zone), known = new Map(invoices.map(invoice => [invoice.externalId, invoice.status]));
  const future = deliveries.filter(delivery => delivery.status !== DELIVERED), past = deliveries.filter(delivery => delivery.status === DELIVERED).reverse();
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Deliveries" actions={<AddDeliveryButton accountNumber={customer.accountNumber} who={`${customerName(customer)}, Account ${customer.accountNumber}`} today={today} choices={choices} />} />
    {deliveries.length === 0 ? <NothingPage kind="deliveries" imported={imported} none="No Deliveries" /> : <div className={styles.sections}>
      {billing !== null && billing.deliveryInstructions !== null && <section className={`${styles.panel} ${styles.smallHead}`} aria-labelledby="instructions"><h2 id="instructions">Delivery Instructions</h2><p>{billing.deliveryInstructions}</p></section>}
      <section aria-labelledby="future"><h2 id="future">Future Deliveries</h2>{future.length === 0 ? <p className={styles.nothing}>No delivery is scheduled.</p> : future.map(delivery => {
        const day = dayOf(delivery.deliveryDate), due = dueText(day, today);
        return <article key={delivery.id} className={styles.panel} data-delivery={delivery.externalId}>
          <div className={styles.listHead}><p className={styles.quiet}>{delivery.externalId} · {delivery.status}{delivery.poNumber !== null && ` · PO ${delivery.poNumber}`}{delivery.source === PORTAL_SOURCE && " · Added in the Portal"}</p>
            {delivery.source === PORTAL_SOURCE && <RemoveDeliveryButton accountNumber={customer.accountNumber} number={delivery.externalId} />}</div>
          <h3 className={styles.dueLine}><Day value={delivery.deliveryDate} /> <span data-late={due.late ? "" : undefined}>{due.text}</span></h3>
          <Facts>
            {delivery.instructions !== null && <Fact label="Delivery Instructions" wide>{delivery.instructions}</Fact>}
            {delivery.message !== null && <Fact label="Message" wide>{delivery.message}</Fact>}
            {delivery.serviceNumber !== null && <Fact label="Service"><Link href={`${customerHref(customer.accountNumber, "services")}?service=${encodeURIComponent(delivery.serviceNumber)}`}>{delivery.serviceNumber}</Link></Fact>}
            {delivery.skipsDate !== null && <Fact label="Skips Regular Delivery"><Day value={delivery.skipsDate} /></Fact>}
            <Fact label="Truck"><Words value={delivery.truck} /></Fact><Fact label="Route"><Words value={delivery.route} /></Fact><Fact label="Stop"><Words value={delivery.stop} /></Fact>
            <Fact label="Invoice">{delivery.invoiceNumber !== null && known.has(delivery.invoiceNumber) ? <Link href={customerHref(customer.accountNumber, "billing", delivery.invoiceNumber)}>{delivery.invoiceNumber}</Link> : delivery.invoiceNumber ?? <span className={styles.quiet}>Not invoiced</span>}</Fact>
            {delivery.invoiceNumber !== null && <Fact label="Invoice Status"><Words value={known.get(delivery.invoiceNumber) ?? null} /></Fact>}
          </Facts>
          <Lines delivery={delivery} imported={imported.has("delivery-lines")} />
          <p className={`${styles.sum} ${styles.grandSum}`}><DeliveryTotal delivery={delivery} /></p>
        </article>;
      })}</section>
      {past.length > 0 && <section aria-labelledby="past"><h2 id="past">Past Deliveries</h2><div className={styles.tablePanel}><table className={styles.table}>
        <thead><tr><th>Number</th><th>Date</th><th>Products</th><th>Returned</th><th className={styles.number}>Total</th></tr></thead>
        <tbody>{past.map(delivery => <tr key={delivery.id} data-past-delivery={delivery.externalId}><td>{delivery.externalId}</td><td><Day value={delivery.deliveryDate} /></td>
          <td>{delivery.lines.map(line => <span key={line.position} className={styles.codeLine}><Quantity value={line.quantity} /> x {line.description}</span>)}</td>
          <td>{delivery.lines.filter(line => line.returned !== null).map(line => <span key={line.position} className={styles.codeLine}><Quantity value={line.returned} /></span>)}</td>
          <td className={styles.number}><DeliveryTotal delivery={delivery} bare /></td></tr>)}</tbody></table></div></section>}
    </div>}
  </>;
}
