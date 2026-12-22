import { formatStoredPhone } from "@/lib/phone";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, customerName, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import { Fact } from "../../values";
import BillingDetails from "./BillingDetails";
import ProfileForm from "./ProfileForm";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerDetailsPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const missing = <span className={styles.quiet}>Not given</span>;
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Customer Details" />
    <div className={styles.details}>
      <section aria-labelledby="from-waterflex">
        <h2 id="from-waterflex">From WaterFlex</h2><div className={styles.panel}>
        <p className={styles.hint}>These come from WaterFlex&rsquo;s account export and are changed there.</p>
        <dl className={styles.facts}>
          <Fact label="Name">{customer.name === null ? missing : customerName(customer)}</Fact>
          <Fact label="Address">{customer.line1}{customer.line2 !== null && `, ${customer.line2}`}, {customer.city}, {customer.state} {customer.postalCode}</Fact>
          <Fact label="Phone">{customer.phone === null ? missing : formatStoredPhone(customer.phone)}{customer.profile.phone !== null && " (corrected here)"}</Fact>
          <Fact label="Email">{customer.email ?? missing}{customer.profile.email !== null && " (corrected here)"}</Fact>
          <Fact label="Location">{customer.location === null ? "No coordinates (follow-up only)" : `${customer.location.lat.toFixed(5)}, ${customer.location.lng.toFixed(5)}`}</Fact>
        </dl></div>
      </section>
      <section aria-labelledby="kept-here">
        <h2 id="kept-here">Remark and Corrected Contact</h2>
        <div className={styles.panel}><ProfileForm key={customer.id} accountNumber={customer.accountNumber} profile={customer.profile} /></div>
      </section>
      <BillingDetails clientId={clientId} customer={customer} />
    </div>
  </>;
}
