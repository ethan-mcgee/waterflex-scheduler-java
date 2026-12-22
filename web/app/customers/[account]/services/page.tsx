import type { ReactNode } from "react";
import Link from "next/link";
import { customerDeliveries, customerServices, DELIVERED, importedKinds } from "@/lib/customerData";
import { customerHref } from "@/lib/customerSections";
import { SERVICE_TYPES, serviceType } from "@/lib/customerServicesCore";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { contactOf } from "@/lib/accountLookup";
import { openCustomer } from "../../openCustomer";
import { SERVICE_ICONS } from "../../serviceIcons";
import { Cash, Day, Fact, Facts, NothingPage, Percent, Quantity, UnitPrice, Words, YesNo } from "../../values";
import EmailCalendar from "./EmailCalendar";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

const UPCOMING = 3, RECENT = 3;

/** A titled group of values, as many of the page's six columns wide as it needs. */
function Group({ id, title, columns = 6, gray = false, children }: { id: string; title: string; columns?: 2 | 4 | 6; gray?: boolean; children: ReactNode }) {
  return <section className={gray ? styles.grayBox : undefined} data-columns={columns} aria-labelledby={id}><h2 id={id}>{title}</h2><Facts>{children}</Facts></section>;
}

export default async function CustomerServicesPage({ params, searchParams }: { params: Promise<{ account: string }>; searchParams: Promise<{ service?: string | string[] }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const [imported, services, deliveries, { service: asked }] = await Promise.all([importedKinds(clientId), customerServices(clientId, customer.id), customerDeliveries(clientId, customer.id), searchParams]);
  const service = services.find(row => row.externalId === asked) ?? services[0];
  const here = customerHref(customer.accountNumber, "services");
  const type = service === undefined ? null : serviceType(service.type);
  const delivers = type === "DELIVERY" || type === "DELIVERY_RENTAL", rents = type === "RENTAL" || type === "DELIVERY_RENTAL";
  const ended = service !== undefined && (service.terminationDate !== null || service.terminationReason !== null);
  const upcoming = deliveries.filter(row => row.status !== DELIVERED).slice(0, UPCOMING), recent = deliveries.filter(row => row.status === DELIVERED).slice(-RECENT).reverse();
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Services" />
    {service === undefined || type === null ? <NothingPage kind="services" imported={imported} none="No Services" /> : <div className={`${styles.panel} ${styles.tabPanel}`}>
      <nav className={styles.tabs} aria-label="Services">{services.map(row => { const kind = serviceType(row.type), Icon = SERVICE_ICONS[kind];
        return <Link key={row.id} href={`${here}?service=${encodeURIComponent(row.externalId)}`} aria-current={row.id === service.id ? "page" : undefined}><Icon size={19} aria-hidden />{SERVICE_TYPES[kind]} #{row.externalId}</Link>; })}</nav>
      <div className={styles.valueSections} data-service={service.externalId}>
        <div className={styles.values}>
          <Group id="general" title="General" columns={ended ? 4 : 6}>
            <Fact label="Service Code">{service.code === null && service.description === null ? <Words value={null} /> : [service.code, service.description].filter(part => part !== null).join(" ")}</Fact>
            <Fact label="Start"><Day value={service.startDate} /></Fact><Fact label="Sales"><Words value={service.salesperson} /></Fact><Fact label="Purchase Order"><Words value={service.poNumber} /></Fact>
          </Group>
          {ended && <Group id="termination" title="Service Termination" columns={2} gray><Fact label="Reason"><Words value={service.terminationReason} /></Fact><Fact label="Date"><Day value={service.terminationDate} /></Fact></Group>}
          {(service.standbyReason !== null || service.reinstateDate !== null) && <Group id="standby" title="Standby">
            <Fact label="Reason Code"><Words value={service.standbyReason} /></Fact><Fact label="Reinstate Date"><Day value={service.reinstateDate} /></Fact><Fact label="Units"><Quantity value={service.standbyUnits} /></Fact>
            <Fact label="Total"><Cash value={service.standbyTotal} /></Fact><Fact label="Tax"><Cash value={service.standbyTax} /></Fact></Group>}
        </div>
        <div className={styles.values}>
          <Group id="service-details" title="Service Details">
            {(delivers || rents) && <><Fact label={delivers ? "Next Delivery Date" : "Next Date"}><Day value={service.nextDate} /></Fact><Fact label="Frequency"><Words value={service.frequency} /></Fact></>}
            {delivers && <><Fact label="Tickets"><YesNo value={service.tickets} /></Fact><Fact label="Standard Quantity"><Quantity value={service.standardQuantity} /></Fact><Fact label="Transaction Code"><Words value={service.transactionCode} /></Fact>
              <Fact label="Type"><Words value={service.cycleType} /></Fact>
              <Fact label="Route & Truck">{service.stops.length === 0 ? <Words value={null} /> : service.stops.map(stop => <span key={stop.position} className={styles.codeLine}>
                {[stop.route === null ? null : `Route ${stop.route}`, stop.truck === null ? null : `Truck ${stop.truck}`].filter(part => part !== null).join(", ") || <Words value={null} />}</span>)}</Fact>
              <Fact label="Stop">{service.stops.length === 0 ? <Words value={null} /> : service.stops.map(stop => <span key={stop.position} className={styles.codeLine}><Words value={stop.stop} /></span>)}</Fact></>}
            {rents && <><Fact label="Rate"><UnitPrice value={service.rate} /></Fact>
              <Fact label="Discount"><Cash value={service.discount} /></Fact><Fact label="Annual or Semiannual Billing"><Words value={service.annualBilling} /></Fact><Fact label="Next Annual Date"><Day value={service.nextAnnualDate} /></Fact></>}
            {type === "CONTRACT" && <><Fact label="Payment Amount"><Cash value={service.paymentAmount} /></Fact><Fact label="Remaining Balance"><Cash value={service.remainingBalance} /></Fact><Fact label="Next Payment Date"><Day value={service.nextPaymentDate} /></Fact>
              <Fact label="Remaining Terms"><Words value={service.remainingTerms} /></Fact><Fact label="Original Terms"><Words value={service.originalTerms} /></Fact><Fact label="Loan Number"><Words value={service.loanNumber} /></Fact>
              <Fact label="Loan Date"><Day value={service.loanDate} /></Fact><Fact label="Interest Rate"><Percent value={service.interestRate} /></Fact><Fact label="First Payment Date"><Day value={service.firstPaymentDate} /></Fact>
              <Fact label="Sale Amount"><Cash value={service.saleAmount} /></Fact><Fact label="Down Payment"><Cash value={service.downPayment} /></Fact><Fact label="Amount Financed"><Cash value={service.amountFinanced} /></Fact>
              <Fact label="Interest to Date"><Cash value={service.interestToDate} /></Fact><Fact label="Year to Date Interest"><Cash value={service.interestThisYear} /></Fact><Fact label="Employee"><Words value={service.employee} /></Fact></>}
            <Fact label="Location">{service.location === null && service.locationNumber === null ? <Words value={null} /> : [service.locationNumber, service.location].filter(part => part !== null).join(" ")}</Fact>
          </Group>
          {(delivers || rents) && <Group id="deposit" title="Deposit" columns={2}><Fact label="Equipment"><Cash value={service.equipmentDeposit} /></Fact><Fact label="Crate"><Cash value={service.crateDeposit} /></Fact></Group>}
          {rents && <Group id="rate-change" title="Rate Change" columns={2}><Fact label="Last Rate Change"><Day value={service.rateChangeDate} /></Fact><Fact label="Previous Rate"><UnitPrice value={service.previousRate} /></Fact></Group>}
        </div>
        {delivers && <div className={styles.values}>
          <section data-columns={3} aria-labelledby="future-dates"><h2 id="future-dates">Future Delivery Dates</h2>
            {deliveries.length === 0 ? <p className={styles.quiet}>{imported.has("deliveries") ? "This customer has no deliveries." : "Deliveries have not been imported for this dealership yet."}</p> : <>
              <Facts>{upcoming.length === 0 ? <Fact label="Next Deliveries">None scheduled</Fact> : upcoming.map((row, index) => <Fact key={row.id} label={`Delivery ${index + 1}`}><Day value={row.deliveryDate} /></Fact>)}</Facts>
              <EmailCalendar key={contactOf(customer).email} email={contactOf(customer).email} /></>}</section>
          {recent.length > 0 && <section data-columns={3} aria-labelledby="past-deliveries"><h2 id="past-deliveries">Past Deliveries</h2><table className={`${styles.table} ${styles.bordered} ${styles.plainHead} ${styles.narrow}`}>
            <thead><tr><th>Delivery Date</th><th className={styles.number}>Delivered</th><th className={styles.number}>Returned</th></tr></thead>
            <tbody>{recent.map(row => <tr key={row.id}><td><Day value={row.deliveryDate} /></td><td className={styles.number}><Quantity value={row.lines[0]?.quantity ?? null} /></td><td className={styles.number}><Quantity value={row.lines[0]?.returned ?? null} /></td></tr>)}</tbody></table></section>}
        </div>}
      </div>
    </div>}
  </>;
}
