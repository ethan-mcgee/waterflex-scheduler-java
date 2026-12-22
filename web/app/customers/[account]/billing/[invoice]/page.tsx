import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, FileX2 } from "lucide-react";
import { accountNumberOf, customerHref } from "@/lib/customerSections";
import { neighbours } from "@/lib/customerWorkOrdersCore";
import { customerInvoices, importedKinds, invoiceLines } from "@/lib/customerData";
import { Button, EmptyState } from "@/app/portal/ui";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../../CustomerFrame";
import { openCustomer } from "../../../openCustomer";
import PrintButton from "../../../PrintButton";
import { Cash, Day, EmailButton, Fact, Facts, Nothing, Quantity, UnitPrice, Words } from "../../../values";
import styles from "../../../customers.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerInvoicePage({ params }: { params: Promise<{ account: string; invoice: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version } = opened;
  const segment = (await params).invoice, asked = accountNumberOf(segment);
  const invoices = await customerInvoices(clientId, customer.id);
  const invoice = invoices.find(row => row.externalId === asked), list = customerHref(customer.accountNumber, "billing");
  if (invoice === undefined) return <>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <EmptyState icon={FileX2} title="No Such Invoice" actions={<Button href={list}>View Invoices</Button>}>Account {customer.accountNumber} has no invoice {asked ?? segment}.</EmptyState>
  </>;
  const [imported, lines] = await Promise.all([importedKinds(clientId), invoiceLines(clientId, invoice.id)]);
  const { previous, next } = neighbours(invoices.map(row => row.externalId), invoice.externalId);
  const step = (number: string | null, label: string, content: ReactNode) => number === null ? null : <Link href={customerHref(customer.accountNumber, "billing", number)} aria-label={`${label} invoice, ${number}`}>{content}</Link>;
  return <div data-print-page>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title={`Invoice ${invoice.externalId}`} crumbs={["Billing & Statements", `Invoice ${invoice.externalId}`]} actions={<><PrintButton /><EmailButton>Email</EmailButton></>} />
    <nav className={styles.stepper} aria-label="Invoices">
      <Link href={list}><ChevronLeft size={14} aria-hidden />All Invoices</Link>
      <span>{step(previous, "Previous", <><ChevronLeft size={14} aria-hidden />Previous</>)}<strong>{invoice.externalId}</strong>{step(next, "Next", <>Next<ChevronRight size={14} aria-hidden /></>)}</span>
    </nav>
    <div className={styles.sheet}>
      <Facts>
        <Fact label="Status">{invoice.status}</Fact><Fact label="Invoice Date"><Day value={invoice.invoiceDate} /></Fact><Fact label="Payment Terms"><Words value={invoice.terms} /></Fact>
        <Fact label="Ship Via"><Words value={invoice.shipVia} /></Fact><Fact label="Ship Date"><Day value={invoice.shipDate} /></Fact>
        <Fact label="PO Number"><Words value={invoice.poNumber} /></Fact><Fact label="SO Number"><Words value={invoice.soNumber} /></Fact>
      </Facts>
      <h2 className={styles.sheetHeading}>Items</h2>
      {lines.length === 0 ? <p className={styles.quiet}>{imported.has("invoice-lines") ? "This invoice has no items." : "Invoice items have not been imported for this dealership yet."}</p> : <table className={styles.table}>
        <thead><tr>{["Shipped", "Returned"].map(name => <th key={name} className={styles.number}>{name}</th>)}<th>Description</th>{["Unit Price", "Extended Price", "Tax", "Total"].map(name => <th key={name} className={styles.number}>{name}</th>)}</tr></thead>
        <tbody>{lines.map(line => <tr key={line.position}><td className={styles.number}><Quantity value={line.shipped} /></td><td className={styles.number}><Quantity value={line.returned} /></td><td>{line.description}</td>
          <td className={styles.number}><UnitPrice value={line.unitPrice} /></td><td className={styles.number}><Cash value={line.extendedPrice} /></td><td className={styles.number}><Cash value={line.tax} /></td><td className={styles.number}><Cash value={line.total} /></td></tr>)}</tbody></table>}
      <dl className={styles.totals}>
        {([["Subtotal", invoice.subtotal], ["Net Deposit", invoice.netDeposit], ["Freight", invoice.freight], ["Discount", invoice.discount], ["Total Tax", invoice.tax], ["Invoice Total", invoice.total], ["Open Amount", invoice.openAmount]] as const)
          .map(([label, value]) => <div key={label} data-total={label === "Invoice Total" ? "" : undefined}><dt>{label}</dt><dd><Cash value={value} /></dd></div>)}
      </dl>
    </div>
  </div>;
}
