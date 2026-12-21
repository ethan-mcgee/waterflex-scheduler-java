import type { ReactNode } from "react";
import { formatStoredPhone } from "@/lib/phone";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS, customerName, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import ProfileForm from "./ProfileForm";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

/** The design's sections whose data the portal does not have yet. */
const NOT_YET = ["Payment", "Billing", "Statement Delivery", "Account Status", "Fees & Discounts", "Price Overrides", "Deposits", "Tax Details", "Custom Fields"] as const;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

export default async function CustomerDetailsPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { customer, version } = opened;
  const missing = <span className={styles.quiet}>Not given</span>;
  return <>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Customer Details" />
    <div className={styles.details}>
      <section className={styles.panel} aria-labelledby="from-waterflex">
        <h2 id="from-waterflex">From WaterFlex</h2>
        <p className={styles.hint}>These come from WaterFlex&rsquo;s account export and are changed there.</p>
        <dl className={styles.facts}>
          <Fact label="Name">{customer.name === null ? missing : customerName(customer)}</Fact>
          <Fact label="Address">{customer.line1}{customer.line2 !== null && `, ${customer.line2}`}, {customer.city}, {customer.state} {customer.postalCode}</Fact>
          <Fact label="Phone">{customer.phone === null ? missing : formatStoredPhone(customer.phone)}{customer.profile.phone !== null && " (corrected here)"}</Fact>
          <Fact label="Email">{customer.email ?? missing}{customer.profile.email !== null && " (corrected here)"}</Fact>
          <Fact label="Location">{customer.location === null ? "No coordinates (follow-up only)" : `${customer.location.lat.toFixed(5)}, ${customer.location.lng.toFixed(5)}`}</Fact>
        </dl>
      </section>
      <section className={styles.panel} aria-labelledby="kept-here">
        <h2 id="kept-here">Remark and Communication Preferences</h2>
        <ProfileForm key={customer.id} accountNumber={customer.accountNumber} profile={customer.profile} />
      </section>
      <section className={styles.panel} aria-labelledby="not-yet">
        <h2 id="not-yet">Not Available Yet</h2>
        <p className={styles.hint}>The portal does not receive these from WaterFlex yet.</p>
        <ul className={styles.notYet}>{NOT_YET.map(name => <li key={name}>{name}</li>)}</ul>
      </section>
    </div>
  </>;
}
