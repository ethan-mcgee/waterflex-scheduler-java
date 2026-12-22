import Link from "next/link";
import { FileText, RefreshCw, Truck, type LucideIcon } from "lucide-react";
import { customerDeliveries, customerServices, DELIVERED, importedKinds } from "@/lib/customerData";
import { customerHref } from "@/lib/customerSections";
import { SERVICE_TYPES, serviceType, type ServiceType } from "@/lib/customerServicesCore";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import { Cash, Day, Fact, Facts, NothingPage, Percent, Quantity, UnitPrice, Words, YesNo } from "../../values";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

const ICONS: Readonly<Record<ServiceType, LucideIcon>> = { DELIVERY: Truck, RENTAL: RefreshCw, CONTRACT: FileText, DELIVERY_RENTAL: Truck };
const UPCOMING = 3, RECENT = 3;

export default async function CustomerServicesPage({ params, searchParams }: { params: Promise<{ account: string }>; searchParams: Promise<{ service?: string | string[] }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const [imported, services, deliveries, { service: asked }] = await Promise.all([importedKinds(clientId), customerServices(clientId, customer.id), customerDeliveries(clientId, customer.id), searchParams]);
  const service = services.find(row => row.externalId === asked) ?? services[0];
  const here = customerHref(customer.accountNumber, "services");
  const type = service === undefined ? null : serviceType(service.type);
  const delivers = type === "DELIVERY" || type === "DELIVERY_RENTAL", rents = type === "RENTAL" || type === "DELIVERY_RENTAL";
  const upcoming = deliveries.filter(row => row.status !== DELIVERED).slice(0, UPCOMING), recent = deliveries.filter(row => row.status === DELIVERED).slice(-RECENT).reverse();
  return <>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Services" />
    {service === undefined || type === null ? <NothingPage kind="services" imported={imported} none="No Services" /> : <div className={styles.panel}>
      <nav className={styles.tabs} aria-label="Services">{services.map(row => { const kind = serviceType(row.type), Icon = ICONS[kind];
        return <Link key={row.id} href={`${here}?service=${encodeURIComponent(row.externalId)}`} aria-current={row.id === service.id ? "page" : undefined}><Icon size={15} aria-hidden />{SERVICE_TYPES[kind]} #{row.externalId}</Link>; })}</nav>
      <div className={styles.valueSections} data-service={service.externalId}>
        <section aria-labelledby="general"><h2 id="general">General</h2><Facts>
          <Fact label="Service Code">{service.code === null && service.description === null ? <Words value={null} /> : [service.code, service.description].filter(part => part !== null).join(" ")}</Fact>
          <Fact label="Start"><Day value={service.startDate} /></Fact><Fact label="Sales"><Words value={service.salesperson} /></Fact><Fact label="Purchase Order"><Words value={service.poNumber} /></Fact>
          <Fact label="Location">{service.location === null && service.locationNumber === null ? <Words value={null} /> : [service.locationNumber, service.location].filter(part => part !== null).join(" ")}</Fact>
        </Facts></section>
        {(service.terminationDate !== null || service.terminationReason !== null) && <section aria-labelledby="termination"><h2 id="termination">Service Termination</h2><Facts>
          <Fact label="Reason"><Words value={service.terminationReason} /></Fact><Fact label="Date"><Day value={service.terminationDate} /></Fact></Facts></section>}
        {(service.standbyReason !== null || service.reinstateDate !== null) && <section aria-labelledby="standby"><h2 id="standby">Standby</h2><Facts>
          <Fact label="Reason Code"><Words value={service.standbyReason} /></Fact><Fact label="Reinstate Date"><Day value={service.reinstateDate} /></Fact><Fact label="Units"><Quantity value={service.standbyUnits} /></Fact>
          <Fact label="Total"><Cash value={service.standbyTotal} /></Fact><Fact label="Tax"><Cash value={service.standbyTax} /></Fact></Facts></section>}
        <section aria-labelledby="service-details"><h2 id="service-details">Service Details</h2><Facts>
          {(delivers || rents) && <><Fact label={delivers ? "Next Delivery Date" : "Next Date"}><Day value={service.nextDate} /></Fact><Fact label="Frequency"><Words value={service.frequency} /></Fact></>}
          {delivers && <><Fact label="Tickets"><YesNo value={service.tickets} /></Fact><Fact label="Standard Quantity"><Quantity value={service.standardQuantity} /></Fact><Fact label="Transaction Code"><Words value={service.transactionCode} /></Fact>
            <Fact label="Type"><Words value={service.cycleType} /></Fact>
            <Fact label="Route, Truck and Stop">{service.stops.length === 0 ? <Words value={null} /> : service.stops.map(stop => <span key={stop.position} className={styles.codeLine}>
              {[stop.route === null ? null : `Route ${stop.route}`, stop.truck === null ? null : `Truck ${stop.truck}`, stop.stop === null ? null : `Stop ${stop.stop}`].filter(part => part !== null).join(", ")}</span>)}</Fact></>}
          {rents && <><Fact label="Rate"><UnitPrice value={service.rate} /></Fact><Fact label="Previous Rate"><UnitPrice value={service.previousRate} /></Fact><Fact label="Last Rate Change"><Day value={service.rateChangeDate} /></Fact>
            <Fact label="Discount"><Cash value={service.discount} /></Fact><Fact label="Annual or Semiannual Billing"><Words value={service.annualBilling} /></Fact><Fact label="Next Annual Date"><Day value={service.nextAnnualDate} /></Fact></>}
          {(delivers || rents) && <><Fact label="Equipment Deposit"><Cash value={service.equipmentDeposit} /></Fact><Fact label="Crate Deposit"><Cash value={service.crateDeposit} /></Fact></>}
          {type === "CONTRACT" && <><Fact label="Payment Amount"><Cash value={service.paymentAmount} /></Fact><Fact label="Remaining Balance"><Cash value={service.remainingBalance} /></Fact><Fact label="Next Payment Date"><Day value={service.nextPaymentDate} /></Fact>
            <Fact label="Remaining Terms"><Words value={service.remainingTerms} /></Fact><Fact label="Original Terms"><Words value={service.originalTerms} /></Fact><Fact label="Loan Number"><Words value={service.loanNumber} /></Fact>
            <Fact label="Loan Date"><Day value={service.loanDate} /></Fact><Fact label="Interest Rate"><Percent value={service.interestRate} /></Fact><Fact label="First Payment Date"><Day value={service.firstPaymentDate} /></Fact>
            <Fact label="Sale Amount"><Cash value={service.saleAmount} /></Fact><Fact label="Down Payment"><Cash value={service.downPayment} /></Fact><Fact label="Amount Financed"><Cash value={service.amountFinanced} /></Fact>
            <Fact label="Interest to Date"><Cash value={service.interestToDate} /></Fact><Fact label="Year to Date Interest"><Cash value={service.interestThisYear} /></Fact><Fact label="Employee"><Words value={service.employee} /></Fact></>}
        </Facts></section>
        {delivers && <section aria-labelledby="dates"><h2 id="dates">Deliveries</h2>{deliveries.length === 0 ? <p className={styles.quiet}>{imported.has("deliveries") ? "This customer has no deliveries." : "Deliveries have not been imported for this dealership yet."}</p> : <>
          <Facts>{upcoming.length === 0 ? <Fact label="Next Deliveries">None scheduled</Fact> : upcoming.map((row, index) => <Fact key={row.id} label={`Delivery ${index + 1}`}><Day value={row.deliveryDate} /></Fact>)}</Facts>
          {recent.length > 0 && <table className={styles.table}><thead><tr><th>Past Delivery</th><th className={styles.number}>Delivered</th><th className={styles.number}>Returned</th></tr></thead>
            <tbody>{recent.map(row => <tr key={row.id}><td><Day value={row.deliveryDate} /></td><td className={styles.number}><Quantity value={row.lines[0]?.quantity ?? null} /></td><td className={styles.number}><Quantity value={row.lines[0]?.returned ?? null} /></td></tr>)}</tbody></table>}
        </>}</section>}
      </div>
    </div>}
  </>;
}
