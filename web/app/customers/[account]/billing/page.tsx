import Link from "next/link";
import { customerHref } from "@/lib/customerSections";
import { customerBalances, customerBilling, customerDocuments, customerInvoices, importedKinds, PERIOD_LABELS } from "@/lib/customerData";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import { Cash, Day, Fact, Facts, Nothing, OpenCash, Words, YesNo } from "../../values";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerBillingPage({ params, searchParams }: { params: Promise<{ account: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const [imported, billing, balances, invoices, documents, { view }] = await Promise.all([importedKinds(clientId), customerBilling(clientId, customer.id), customerBalances(clientId, customer.id),
    customerInvoices(clientId, customer.id), customerDocuments(clientId, customer.id), searchParams]);
  const statements = view === "statements", here = customerHref(customer.accountNumber, "billing");
  const noticed = billing !== null && (billing.noticeDate !== null || billing.noticeLetter !== null || billing.delinquentBalance !== null);
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Billing & Statements" />
    <div className={styles.sections}>
      <section aria-label="Billing">{billing === null ? <Nothing kind="billing" imported={imported} /> : <div className={styles.panel}><Facts>
        <Fact label="Billing Code"><Words value={billing.billingCode} /></Fact>
        <Fact label="Invoice Billing"><YesNo value={billing.payByInvoice} /></Fact>
        <Fact label="Last Payment Date"><Day value={billing.lastPaymentDate} /></Fact>
        <Fact label="Last Payment Amount"><Cash value={billing.lastPaymentAmount} /></Fact>
      </Facts></div>}</section>
      {noticed && <section aria-labelledby="notices"><h2 id="notices">Delinquent Notices</h2><div className={styles.tablePanel}><table className={styles.table}>
        <thead><tr><th>Collection Last Notice Date</th><th>Last Delinquent Letter</th><th className={styles.number}>Balance on Notice</th><th>Period of Last Notice</th><th className={styles.number}>Delinquent Balance</th></tr></thead>
        <tbody><tr><td><Day value={billing.noticeDate} /></td><td><Words value={billing.noticeLetter} /></td><td className={styles.number}><Cash value={billing.noticeBalance} /></td><td><Words value={billing.noticePeriod} /></td>
          <td className={styles.number}><Cash value={billing.delinquentBalance} /></td></tr></tbody></table></div></section>}
      <section aria-labelledby="balances"><h2 id="balances">Balances</h2>{balances.length === 0 ? <Nothing kind="balances" imported={imported} /> : <div className={styles.tablePanel}><table className={styles.table}>
        <thead><tr><th>Period</th>{["Amount", "0-30", "31-60", "61-90", "91-120", "121-150", "150+"].map(name => <th key={name} className={styles.number}>{name}</th>)}</tr></thead>
        <tbody>{balances.map(row => <tr key={row.period} data-period={row.period}><td>{PERIOD_LABELS[row.period]}</td>
          {[row.amount, row.days0, row.days31, row.days61, row.days91, row.days121, row.days151].map((value, index) => <td key={index} className={styles.number}><Cash value={value} /></td>)}</tr>)}</tbody></table></div>}</section>
      <section aria-labelledby="documents"><h2 id="documents">Documents</h2>
        <div className={`${styles.panel} ${styles.tabPanel}`}><nav className={styles.tabs} aria-label="Documents">
          <Link href={here} aria-current={statements ? undefined : "page"} scroll={false}>Invoices</Link>
          <Link href={`${here}?view=statements`} aria-current={statements ? "page" : undefined} scroll={false}>Statements & Documents</Link>
        </nav>
        {statements ? documents.length === 0 ? <Nothing kind="documents" imported={imported} /> : <><div className={styles.tablePanel}><table className={styles.table}>
            <thead><tr><th>Name</th><th>Type</th><th className={styles.number}>Date</th></tr></thead>
            <tbody>{documents.map(row => <tr key={row.id}><td>{row.name}</td><td>{row.type === "STATEMENT" ? "Statement" : "Document"}</td><td className={styles.number}><Day value={row.documentDate} /></td></tr>)}</tbody></table></div>
            <p className={styles.hint}>The files themselves are kept in WaterFlex.</p></>
          : invoices.length === 0 ? <Nothing kind="invoices" imported={imported} /> : <div className={styles.tablePanel}><table className={styles.table}>
            <thead><tr><th>Number</th><th>Status</th><th>Date</th><th className={styles.number}>Open Amount</th><th className={styles.number}>Total</th></tr></thead>
            <tbody>{invoices.map(row => <tr key={row.id} data-invoice={row.externalId}><td><Link href={customerHref(customer.accountNumber, "billing", row.externalId)}>{row.externalId}</Link></td><td>{row.status}</td><td><Day value={row.invoiceDate} /></td>
              <td className={styles.number}><OpenCash value={row.openAmount} /></td><td className={styles.number}><Cash value={row.total} /></td></tr>)}</tbody></table></div>}
        </div>
      </section>
    </div>
  </>;
}
