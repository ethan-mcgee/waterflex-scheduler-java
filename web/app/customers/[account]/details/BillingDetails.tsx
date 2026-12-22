import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { contactOf, type CustomerAccount } from "@/lib/accountLookup";
import { formatStoredPhone } from "@/lib/phone";
import { customerBilling, customerCustomFields, customerDeposits, customerPrices, importedKinds } from "@/lib/customerData";
import { Cash, Dash, Day, Fact, Facts, Nothing, Percent, Quantity, UnitPrice, Words, YesNo } from "../../values";
import styles from "../../customers.module.css";

/** A titled card; `flush` lets its table reach the card's edges. */
function Section({ id, title, flush = false, children }: { id: string; title: string; flush?: boolean; children: ReactNode }) {
  return <section aria-labelledby={id}><h2 id={id}>{title}</h2><div className={flush ? `${styles.panel} ${styles.flush}` : styles.panel}>{children}</div></section>;
}

/** Whether the customer may be written to there: a check mark, or the words when they asked not to be. */
function Allowed({ to, optOut }: { to: string | null; optOut: boolean }) {
  return optOut ? <>Do Not Send</> : to === null ? <Dash means="Nowhere to send" /> : <Check size={14} aria-label="Allowed" />;
}

/** Where statements go. WaterFlex names an address, and the service address is the one the portal has. */
function statementsTo(sendTo: string | null, { line1, line2, city, state, postalCode }: CustomerAccount): string | null {
  return sendTo !== null && /^(service|delivery) address$/i.test(sendTo.trim()) ? `${sendTo.trim()} (${line1}${line2 === null ? "" : `, ${line2}`}, ${city}, ${state} ${postalCode})` : sendTo;
}

/** How WaterFlex bills the customer, their standing, and their own prices, deposits and fields. All of it is changed in WaterFlex. */
export default async function BillingDetails({ clientId, customer }: { clientId: string; customer: CustomerAccount }) {
  const accountId = customer.id, { phone, email } = contactOf(customer);
  const [imported, billing, prices, deposits, fields] = await Promise.all([importedKinds(clientId), customerBilling(clientId, accountId), customerPrices(clientId, accountId), customerDeposits(clientId, accountId), customerCustomFields(clientId, accountId)]);
  const agreed = <div className={styles.split}>
    <Section id="prices" title="Price Overrides" flush>{prices.length === 0 ? <Nothing kind="prices" imported={imported} /> : <table className={styles.table}>
      <thead><tr><th>Transaction</th><th>Override Reason</th><th className={styles.number}>Deposit</th><th className={styles.number}>Unit Price</th></tr></thead>
      <tbody>{prices.map(price => <tr key={price.id}><td>{price.description}</td><td><Words value={price.reason} /></td><td className={styles.number}><UnitPrice value={price.deposit} /></td>
        <td className={styles.number}>{price.breaks.length === 0 ? <UnitPrice value={price.unitPrice} /> : <details className={styles.breaks}><summary>{price.breakType === "INCREMENTAL" ? "Incremental" : "Cumulative"}</summary>
          <table><thead><tr><th>At Least</th><th>Up To</th><th>Price</th></tr></thead><tbody>{price.breaks.map(row => <tr key={row.position}><td><Quantity value={row.atLeast} /></td><td>{row.upTo === null ? "No limit" : <Quantity value={row.upTo} />}</td><td><UnitPrice value={row.price} /></td></tr>)}</tbody></table>
        </details>}</td></tr>)}</tbody></table>}</Section>
    <Section id="deposits" title="Deposits" flush>{deposits.length === 0 ? <Nothing kind="deposits" imported={imported} /> : <table className={styles.table}>
      <thead><tr><th>Transaction</th><th className={styles.number}>Current Quantity</th><th className={styles.number}>Current Amount</th></tr></thead>
      <tbody>{deposits.map(deposit => <tr key={deposit.id}><td>{deposit.description}</td><td className={styles.number}><Quantity value={deposit.quantity} /></td><td className={styles.number}><Cash value={deposit.amount} /></td></tr>)}</tbody></table>}</Section>
  </div>;
  const communication = <section aria-labelledby="communication"><h2 id="communication">Communication Preferences</h2><div className={styles.preferences}>
    <div className={styles.tablePanel}><table className={styles.table}><thead><tr><th>Phone</th><th>Text Messages</th></tr></thead>
      <tbody><tr><td>{phone === null ? <Words value={null} /> : formatStoredPhone(phone)}</td><td><Allowed to={phone} optOut={customer.profile.textOptOut} /></td></tr></tbody></table></div>
    <div className={styles.tablePanel}><table className={styles.table}><thead><tr><th>Email</th><th>Emails</th></tr></thead>
      <tbody><tr><td><Words value={email} /></td><td><Allowed to={email} optOut={customer.profile.emailOptOut} /></td></tr></tbody></table></div>
    <div className={styles.panel}><Facts><Fact label="Marketing"><YesNo value={billing?.marketing ?? null} /></Fact></Facts></div>
  </div></section>;
  return <>
    {billing === null ? <><Section id="billing" title="Billing"><Nothing kind="billing" imported={imported} /></Section>{communication}</> : <>
      <Section id="payment" title="Payment Preferences"><Facts><Fact label="AutoPay"><Words value={billing.autopayMethod} /></Fact><Fact label="AutoPay Limit"><Cash value={billing.autopayLimit} /></Fact></Facts></Section>
      <Section id="billing" title="Billing Preferences"><Facts>
        <Fact label="Pay by Invoice"><YesNo value={billing.payByInvoice} /></Fact><Fact label="Bill by Invoice or Ticket"><Words value={billing.billBy} /></Fact><Fact label="Statement Type"><Words value={billing.statementType} /></Fact>
        <Fact label="Terms"><Words value={billing.terms} /></Fact><Fact label="Billing Cycle"><Words value={billing.billingCycle} /></Fact><Fact label="Billing Code"><Words value={billing.billingCode} /></Fact>
        <Fact label="Statement Message"><Words value={billing.statementMessage} /></Fact><Fact label="PO Number"><Words value={billing.poNumber} /></Fact></Facts></Section>
      <Section id="statements" title="Statement Delivery"><Facts>
        <Fact label="Send Statements To" wide><Words value={statementsTo(billing.sendStatementsTo, customer)} /></Fact><Fact label="Processing Option"><Words value={billing.processingOption} /></Fact><Fact label="Mail Invoices"><YesNo value={billing.mailInvoices} /></Fact>
        <Fact label="Receive Inserts"><YesNo value={billing.receiveInserts} /></Fact><Fact label="Include Route Invoices"><YesNo value={billing.includeRouteInvoices} /></Fact><Fact label="Group Billing"><YesNo value={billing.groupBilling} /></Fact></Facts></Section>
      {communication}
      <Section id="standing" title="Account Status"><Facts>
        <Fact label="Status"><Words value={billing.status} /></Fact><Fact label="Start Date"><Day value={billing.startDate} /></Fact><Fact label="Customer Type"><Words value={billing.customerType} /></Fact>
        <Fact label="Standby Reason"><Words value={billing.standbyReason} /></Fact><Fact label="Reinstate Date"><Day value={billing.reinstateDate} /></Fact><Fact label="Termination Reason"><Words value={billing.terminationReason} /></Fact>
        <Fact label="Termination Date"><Day value={billing.terminationDate} /></Fact><Fact label="Credit Status"><Words value={billing.creditStatus} /></Fact><Fact label="Credit Limit"><Cash value={billing.creditLimit} /></Fact>
        <Fact label="Credit Warning"><Words value={billing.creditWarning} /></Fact><Fact label="Send Delinquent Notices"><YesNo value={billing.sendDelinquentNotices} /></Fact><Fact label="Signature Required"><YesNo value={billing.signatureRequired} /></Fact>
        <Fact label="Map Optimization"><Words value={billing.mapOptimization} /></Fact></Facts></Section>
      <Section id="fees" title="Fees & Discounts"><Facts>
        <Fact label="Late Charge Code"><Words value={billing.lateChargeCode} /></Fact><Fact label="Finance Charge"><YesNo value={billing.financeCharge} /></Fact><Fact label="Finance Charge Rate"><Percent value={billing.financeChargeRate} /></Fact>
        <Fact label="Paper Statement Fee"><YesNo value={billing.paperStatementFee} /></Fact><Fact label="Fuel Surcharge"><YesNo value={billing.fuelSurcharge} /></Fact><Fact label="Apply Discount to Invoices"><YesNo value={billing.discountInvoices} /></Fact>
        <Fact label="Discount Rate"><Percent value={billing.discountRate} /></Fact></Facts></Section>
      {agreed}
      <Section id="tax" title="Tax Details"><Facts>
        <Fact label="Tax Exempt"><YesNo value={billing.taxExempt} /></Fact><Fact label="Tax ID Number">{billing.taxIdLastFour === null ? <Words value={null} /> : `Ends in ${billing.taxIdLastFour}`}</Fact>
        <Fact label="State Tax Code"><Words value={billing.stateTaxCode} /></Fact><Fact label="Local Tax Code"><Words value={billing.localTaxCode} /></Fact><Fact label="Other Tax Code"><Words value={billing.otherTaxCode} /></Fact></Facts></Section>
    </>}
    {billing === null && agreed}
    <Section id="custom" title="Custom Fields" flush>{fields.length === 0 ? <Nothing kind="custom-fields" imported={imported} /> : <table className={styles.table}>
      <thead><tr><th>Name</th><th>Show on Work Order</th><th>Value</th></tr></thead>
      <tbody>{fields.map(field => <tr key={field.id}><td>{field.externalId}</td><td>{field.showOnWorkOrder === true ? <Check size={14} aria-label="Yes" /> : <YesNo value={field.showOnWorkOrder} />}</td><td><Words value={field.value} /></td></tr>)}</tbody></table>}</Section>
  </>;
}
