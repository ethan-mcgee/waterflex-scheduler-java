import Link from "next/link";
import { Check, SearchX } from "lucide-react";
import { customerInvoices, customerTransactions, importedKinds, SHOWN_TRANSACTIONS, transactionChoices } from "@/lib/customerData";
import { dayOf, historyFilter, historyQuery } from "@/lib/customerDataCore";
import { customerHref } from "@/lib/customerSections";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import { PanelEmpty } from "../../PanelEmpty";
import PrintButton from "../../PrintButton";
import { Cash, Day, EmailButton, NothingPage, Quantity, UnitPrice } from "../../values";
import HistoryFilters from "./HistoryFilters";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerTransactionsPage({ params, searchParams }: { params: Promise<{ account: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const asked = await searchParams;
  const filter = historyFilter(name => { const value = asked[name]; return typeof value === "string" ? value : undefined; });
  const [imported, choices, found, invoices] = await Promise.all([importedKinds(clientId), transactionChoices(clientId, customer.id), customerTransactions(clientId, customer.id, filter, SHOWN_TRANSACTIONS + 1), customerInvoices(clientId, customer.id)]);
  const rows = found.slice(0, SHOWN_TRANSACTIONS), known = new Set(invoices.map(invoice => invoice.externalId)), blank = <span className={styles.quiet} aria-label="Not given">-</span>;
  const here = customerHref(customer.accountNumber, "transactions"), any = choices.descriptions.length > 0;
  return <div data-print-page>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Transactions" actions={any && <>
      <a href={`/api/customers/${encodeURIComponent(customer.accountNumber)}/transactions${historyQuery(filter)}`} download>Export</a><PrintButton /><EmailButton>Email PDF</EmailButton></>} />
    {!any ? <NothingPage kind="transactions" imported={imported} none="No Transactions" /> : <div className={styles.panel}>
      <HistoryFilters here={here} filter={filter} statements={choices.statements.map(day => ({ value: dayOf(day), label: shortDate(dayOf(day)) }))} descriptions={choices.descriptions} />
      {rows.length === 0 ? <PanelEmpty icon={SearchX} title="No Transactions Found">Modify your search selections and try again.</PanelEmpty> : <table className={`${styles.table} ${styles.bordered}`}>
        <thead><tr><th>Date</th><th>Invoice</th><th>Billed</th><th>Description</th><th>Reference</th>{["Quantity", "Returned", "Unit Price", "Tax", "Total"].map(name => <th key={name} className={styles.number}>{name}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id} data-transaction={row.externalId}><td><Day value={row.transactionDate} /></td>
          <td>{row.invoiceNumber === null ? blank : known.has(row.invoiceNumber) ? <Link href={customerHref(customer.accountNumber, "billing", row.invoiceNumber)}>{row.invoiceNumber}</Link> : row.invoiceNumber}</td>
          <td>{row.billed === null ? blank : row.billed ? <Check size={14} aria-label="Billed" /> : "No"}</td><td>{row.description}</td><td>{row.reference ?? blank}</td>
          <td className={styles.number}>{row.quantity === null ? blank : <Quantity value={row.quantity} />}</td><td className={styles.number}>{row.returned === null ? blank : <Quantity value={row.returned} />}</td>
          <td className={styles.number}>{row.unitPrice === null ? blank : <UnitPrice value={row.unitPrice} />}</td><td className={styles.number}>{row.tax === null ? blank : <Cash value={row.tax} />}</td><td className={styles.number}><Cash value={row.total} /></td></tr>)}</tbody></table>}
      {found.length > SHOWN_TRANSACTIONS && <p className={styles.hint}>The latest {SHOWN_TRANSACTIONS} are shown. Narrow the dates, or export them all.</p>}
    </div>}
  </div>;
}
