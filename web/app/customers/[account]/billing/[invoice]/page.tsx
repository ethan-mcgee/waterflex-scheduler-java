import { FileX2 } from "lucide-react";
import { accountNumberOf, customerHref } from "@/lib/customerSections";
import { neighbours } from "@/lib/customerWorkOrdersCore";
import { customerInvoices, importedKinds, invoiceLines } from "@/lib/customerData";
import { Button, EmptyState } from "@/app/portal/ui";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, CustomerCrumbs, NoCustomer, SheetBar, SheetHead } from "../../../CustomerFrame";
import { openCustomer } from "../../../openCustomer";
import PrintButton from "../../../PrintButton";
import { Cash, Dash, Day, EmailButton, Fact, Facts, Nothing, Quantity, UnitPrice, Words } from "../../../values";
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
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <EmptyState icon={FileX2} title="No Such Invoice" actions={<Button href={list}>View Invoices</Button>}>Account {customer.accountNumber} has no invoice {asked ?? segment}.</EmptyState>
  </>;
  const [imported, lines] = await Promise.all([importedKinds(clientId), invoiceLines(clientId, invoice.id)]);
  const { previous, next } = neighbours(invoices.map(row => row.externalId), invoice.externalId);
  return <div data-print-page>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerCrumbs accountNumber={customer.accountNumber} page={["Billing & Statements", `Invoice ${invoice.externalId}`]} />
    <SheetBar list={list} what="invoice" number={invoice.externalId} previous={previous} next={next} href={number => customerHref(customer.accountNumber, "billing", number)} actions={<><PrintButton /><EmailButton>Email</EmailButton></>} />
    <div className={styles.sheet}>
      <SheetHead customer={customer} title={`Invoice ${invoice.externalId}`} status={<span className={styles.state}>{invoice.status}</span>} date={<><span className="sr-only">Invoice Date </span><Day value={invoice.invoiceDate} /></>} />
      <div className={styles.sheetRuled}><Facts>
        <Fact label="Payment Terms"><Words value={invoice.terms} /></Fact>
        <Fact label="Ship Via"><Words value={invoice.shipVia} /></Fact><Fact label="Ship Date"><Day value={invoice.shipDate} /></Fact>
        <Fact label="PO Number"><Words value={invoice.poNumber} /></Fact><Fact label="SO Number"><Words value={invoice.soNumber} /></Fact>
      </Facts></div>
      <h2 className={styles.productsHead}>Items</h2>
      {lines.length === 0 ? <p className={styles.quiet}>{imported.has("invoice-lines") ? "This invoice has no items." : "Invoice items have not been imported for this dealership yet."}</p> : <table className={`${styles.table} ${styles.bordered}`}>
        <thead><tr>{["Shipped", "Returned"].map(name => <th key={name} className={styles.number}>{name}</th>)}<th>Description</th>{["Unit Price", "Extended Price", "Tax", "Total"].map(name => <th key={name} className={styles.number}>{name}</th>)}</tr></thead>
        <tbody>{lines.map(line => <tr key={line.position}><td className={styles.number}><Quantity value={line.shipped} /></td><td className={styles.number}>{line.returned === null ? <Dash means="Not given" /> : <Quantity value={line.returned} />}</td><td>{line.description}</td>
          <td className={styles.number}><UnitPrice value={line.unitPrice} /></td><td className={styles.number}><Cash value={line.extendedPrice} /></td><td className={styles.number}><Cash value={line.tax} /></td><td className={styles.number}><Cash value={line.total} /></td></tr>)}</tbody></table>}
      <dl className={styles.totals}>
        {([["Sub Total", invoice.subtotal], ["Net Deposit", invoice.netDeposit], ["Freight", invoice.freight], ["Discount", invoice.discount], ["Total Tax", invoice.tax], ["Invoice Total", invoice.total], ["Open Amount", invoice.openAmount]] as const)
          .map(([label, value]) => <div key={label} data-total={label === "Invoice Total" ? "" : undefined}><dt>{label}</dt><dd><Cash value={value} /></dd></div>)}
      </dl>
    </div>
  </div>;
}
