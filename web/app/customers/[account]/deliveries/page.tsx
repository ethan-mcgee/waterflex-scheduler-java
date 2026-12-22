import Link from "next/link";
import { todayInTz } from "@/lib/date";
import { customerBilling, customerDeliveries, customerInvoices, DELIVERED, importedKinds } from "@/lib/customerData";
import { dayOf, dueText } from "@/lib/customerDataCore";
import { customerHref } from "@/lib/customerSections";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import { Cash, Day, Fact, Facts, NothingPage, Quantity, UnitPrice, Words } from "../../values";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

type Delivery = Awaited<ReturnType<typeof customerDeliveries>>[number];

function Lines({ delivery, imported }: { delivery: Delivery; imported: boolean }) {
  return delivery.lines.length === 0 ? <p className={styles.quiet}>{imported ? "This delivery has no products." : "Delivery items have not been imported for this dealership yet."}</p> : <table className={styles.table}>
    <thead><tr><th className={styles.number}>Quantity</th><th>Description</th>{["Unit Price", "Extended Price", "Tax", "Total"].map(name => <th key={name} className={styles.number}>{name}</th>)}</tr></thead>
    <tbody>{delivery.lines.map(line => <tr key={line.position}><td className={styles.number}><Quantity value={line.quantity} /></td><td>{line.description}</td><td className={styles.number}><UnitPrice value={line.unitPrice} /></td>
      <td className={styles.number}><Cash value={line.extendedPrice} /></td><td className={styles.number}><Cash value={line.tax} /></td><td className={styles.number}><Cash value={line.total} /></td></tr>)}</tbody></table>;
}

export default async function CustomerDeliveriesPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version, zone } = opened;
  const [imported, deliveries, billing, invoices] = await Promise.all([importedKinds(clientId), customerDeliveries(clientId, customer.id), customerBilling(clientId, customer.id), customerInvoices(clientId, customer.id)]);
  const today = todayInTz(zone), known = new Set(invoices.map(invoice => invoice.externalId));
  const future = deliveries.filter(delivery => delivery.status !== DELIVERED), past = deliveries.filter(delivery => delivery.status === DELIVERED).reverse();
  return <>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Deliveries" />
    {deliveries.length === 0 ? <NothingPage kind="deliveries" imported={imported} none="No Deliveries" /> : <div className={styles.sections}>
      {billing !== null && billing.deliveryInstructions !== null && <section className={styles.panel} aria-labelledby="instructions"><h2 id="instructions">Delivery Instructions</h2><p>{billing.deliveryInstructions}</p></section>}
      <section aria-labelledby="future"><h2 id="future">Future Deliveries</h2>{future.length === 0 ? <p className={styles.nothing}>No delivery is scheduled.</p> : future.map(delivery => {
        const day = dayOf(delivery.deliveryDate), due = dueText(day, today);
        return <article key={delivery.id} className={styles.panel} data-delivery={delivery.externalId}>
          <p className={styles.quiet}>{delivery.externalId} · {delivery.status}{delivery.poNumber !== null && ` · PO ${delivery.poNumber}`}</p>
          <h3 className={styles.dueLine}><Day value={delivery.deliveryDate} /> <span data-late={due.late ? "" : undefined}>{due.text}</span></h3>
          <Facts>
            {delivery.instructions !== null && <Fact label="Delivery Instructions" wide>{delivery.instructions}</Fact>}
            {delivery.message !== null && <Fact label="Message" wide>{delivery.message}</Fact>}
            <Fact label="Truck"><Words value={delivery.truck} /></Fact><Fact label="Route"><Words value={delivery.route} /></Fact><Fact label="Stop"><Words value={delivery.stop} /></Fact>
            <Fact label="Invoice">{delivery.invoiceNumber !== null && known.has(delivery.invoiceNumber) ? <Link href={customerHref(customer.accountNumber, "billing", delivery.invoiceNumber)}>{delivery.invoiceNumber}</Link> : delivery.invoiceNumber ?? <span className={styles.quiet}>Not invoiced</span>}</Fact>
          </Facts>
          <Lines delivery={delivery} imported={imported.has("delivery-lines")} />
          <p className={styles.sum}>Total <strong><Cash value={delivery.total} /></strong></p>
        </article>;
      })}</section>
      {past.length > 0 && <section aria-labelledby="past"><h2 id="past">Past Deliveries</h2><div className={styles.tablePanel}><table className={styles.table}>
        <thead><tr><th>Number</th><th>Date</th><th>Products</th><th>Returned</th><th className={styles.number}>Total</th></tr></thead>
        <tbody>{past.map(delivery => <tr key={delivery.id} data-past-delivery={delivery.externalId}><td>{delivery.externalId}</td><td><Day value={delivery.deliveryDate} /></td>
          <td>{delivery.lines.map(line => <span key={line.position} className={styles.codeLine}><Quantity value={line.quantity} /> x {line.description}</span>)}</td>
          <td>{delivery.lines.filter(line => line.returned !== null).map(line => <span key={line.position} className={styles.codeLine}><Quantity value={line.returned} /></span>)}</td>
          <td className={styles.number}><Cash value={delivery.total} /></td></tr>)}</tbody></table></div></section>}
    </div>}
  </>;
}
