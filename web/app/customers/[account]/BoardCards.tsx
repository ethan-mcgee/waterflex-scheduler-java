import type { ReactNode } from "react";
import Link from "next/link";
import { customerBalances, customerBilling, customerDeliveries, customerEquipment, customerInvoices, customerServices, customerTransactions, DELIVERED, historyCounts, importedKinds } from "@/lib/customerData";
import { dayOf, dueText, pastDueCents } from "@/lib/customerDataCore";
import type { CustomerKind } from "@/lib/customerImportCore";
import { customerHref, type CustomerPage } from "@/lib/customerSections";
import { SERVICE_TYPES, serviceType } from "@/lib/customerServicesCore";
import type { BoardCard } from "@/lib/customerBoardCore";
import { money, storedCents } from "@/lib/moneyCore";
import { SERVICE_ICONS } from "../serviceIcons";
import { Billed, Cash, Dash, Day, Nothing, OpenCash, Quantity, UnitPrice, Words } from "../values";
import styles from "../customers.module.css";

/** How many of each the board shows; each card's own page has them all. */
const SHOWN = 4;
const ALL = { statement: null, description: null, from: null, to: null } as const;

/** The cards filled from what WaterFlex knows, and the page each leads to. */
export const DATA_CARDS = { services: "services", balances: "billing", deliveries: "deliveries", transactions: "transactions", invoices: "billing", equipment: "equipment" } as const satisfies Partial<Record<BoardCard, CustomerPage>>;
export type DataCard = keyof typeof DATA_CARDS;
export const isDataCard = (card: BoardCard): card is DataCard => card in DATA_CARDS;

/** Everything the board's cards show, read together. */
export async function boardData(clientId: string, accountId: string) {
  const [imported, counts, services, billing, balances, deliveries, transactions, invoices, equipment] = await Promise.all([importedKinds(clientId), historyCounts(clientId, accountId), customerServices(clientId, accountId), customerBilling(clientId, accountId), customerBalances(clientId, accountId), customerDeliveries(clientId, accountId),
    customerTransactions(clientId, accountId, ALL, SHOWN), customerInvoices(clientId, accountId, SHOWN), customerEquipment(clientId, accountId)]);
  return { imported, counts, services, billing, balances, deliveries: deliveries.filter(row => row.status !== DELIVERED), transactions, invoices, equipment };
}

type BoardData = Awaited<ReturnType<typeof boardData>>;

/** How many the customer has in all, for the badge beside a card's name; undefined for a card that is not a list. */
export function cardCount(card: DataCard, data: BoardData): number | undefined {
  switch (card) {
    case "services": return data.services.length;
    case "deliveries": return data.deliveries.length;
    case "transactions": return data.counts.transactions;
    case "invoices": return data.counts.invoices;
    case "equipment": return data.equipment.length;
    case "balances": return undefined;
  }
}

const number = styles.number;

/** The two facts that matter most for a kind of service, on one line. */
function ServiceDetails({ service }: { service: BoardData["services"][number] }) {
  const type = serviceType(service.type);
  const delivers = type === "DELIVERY" || type === "DELIVERY_RENTAL", rents = type === "RENTAL" || type === "DELIVERY_RENTAL";
  return <dl className={styles.miniFacts}>
    {delivers && <><div><dt>Next Delivery Date</dt><dd><Day value={service.nextDate} /></dd></div>
      <div><dt>Product</dt><dd>{service.standardQuantity !== null && service.transactionCode !== null && <><Quantity value={service.standardQuantity} /> x </>}<Words value={service.transactionCode} /></dd></div></>}
    {rents && <>{!delivers && service.standardQuantity !== null && <div><dt>Number of Units</dt><dd><Quantity value={service.standardQuantity} /></dd></div>}
      <div><dt>Recurring Rate</dt><dd><UnitPrice value={service.rate} /></dd></div></>}
    {type === "CONTRACT" && <><div><dt>Payment Amount</dt><dd><Cash value={service.paymentAmount} /></dd></div><div><dt>Remaining Balance</dt><dd><Cash value={service.remainingBalance} /></dd></div></>}
  </dl>;
}

/** When the customer last paid and how much, or that WaterFlex gave neither. */
function LastPayment({ billing }: Pick<BoardData, "billing">) {
  if (billing === null || (billing.lastPaymentDate === null && billing.lastPaymentAmount === null)) return <Words value={null} />;
  return <><Day value={billing.lastPaymentDate} /> <Cash value={billing.lastPaymentAmount} /></>;
}

/** The cards' tables have the design's few columns; each card's own page has the rest. */
export function DataCardBody({ card, data, accountNumber, today }: { card: DataCard; data: BoardData; accountNumber: string; today: string }) {
  const nothing = (kind: CustomerKind) => <Nothing kind={kind} imported={data.imported} />;
  const table = (head: ReactNode, body: ReactNode) => <div className={styles.tablePanel}><table className={styles.table}><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>;
  const blank = <span className={styles.quiet}><Dash means="Not given" /></span>;
  switch (card) {
    case "services": return data.services.length === 0 ? nothing("services") : table(<><th>Type</th><th>Description</th><th>Details</th></>, data.services.slice(0, SHOWN).map(row => { const type = serviceType(row.type), Icon = SERVICE_ICONS[type]; return <tr key={row.id}>
      <td className={styles.withIcon}><Icon size={15} aria-hidden /><Link href={`${customerHref(accountNumber, "services")}?service=${encodeURIComponent(row.externalId)}`}>{SERVICE_TYPES[type]} #{row.externalId}</Link></td><td><Words value={row.description} /></td><td><ServiceDetails service={row} /></td></tr>; }));
    case "balances": {
      if (data.balances.length === 0) return nothing("balances");
      const now = data.balances.find(row => row.period === "CURRENT_BALANCE"), last = data.balances.find(row => row.period === "LAST_STATEMENT");
      const late = now === undefined ? null : pastDueCents([now.days31, now.days61, now.days91, now.days121, now.days151].map(storedCents));
      return table(<><th>Outstanding</th><th>Current</th><th>Past Due</th><th>Last Statement</th><th>Last Payment Date & Amount</th></>, <tr>
        <td><Cash value={now?.amount ?? null} /></td><td><Cash value={now?.days0 ?? null} /></td><td>{late === null ? <Words value={null} /> : late > 0 ? <strong className={styles.credit}>{money(late)}</strong> : money(late)}</td>
        <td><Cash value={last?.amount ?? null} /></td><td><LastPayment billing={data.billing} /></td></tr>);
    }
    case "deliveries": return data.deliveries.length === 0 ? data.imported.has("deliveries") ? <p className={styles.nothing}>No delivery is scheduled.</p> : nothing("deliveries") : table(<><th>Scheduled</th><th>Truck</th><th>Products</th></>, data.deliveries.slice(0, SHOWN).map(row => {
      const due = dueText(dayOf(row.deliveryDate), today), [first] = row.lines;
      return <tr key={row.id}><td className={styles.short}><Day value={row.deliveryDate} /> <span className={styles.dueNote} data-late={due.late ? "" : undefined}>{due.text}</span></td><td>{row.truck ?? blank}</td>
        <td className={styles.products}>{first === undefined ? blank : <span><span title={first.description}>{first.description}</span>{row.lines.length > 1 && <strong>+{row.lines.length - 1}<span className="sr-only"> more</span></strong>}</span>}</td></tr>; }));
    case "transactions": return data.transactions.length === 0 ? nothing("transactions") : table(<><th>Date</th><th>Description</th><th className={number}>Quantity</th><th className={number}>Unit Price</th><th className={number}>Tax</th><th className={number}>Total</th><th>Billed</th></>, data.transactions.map(row => <tr key={row.id}>
      <td><Day value={row.transactionDate} /></td><td>{row.description}</td><td className={number}>{row.quantity === null ? blank : <Quantity value={row.quantity} />}</td><td className={number}>{row.unitPrice === null ? blank : <UnitPrice value={row.unitPrice} />}</td>
      <td className={number}>{row.tax === null ? blank : <Cash value={row.tax} />}</td><td className={number}><Cash value={row.total} /></td><td><Billed value={row.billed} /></td></tr>));
    case "invoices": return data.invoices.length === 0 ? nothing("invoices") : table(<><th>Number</th><th>Date</th><th className={number}>Amount</th><th className={number}>Open</th><th>Status</th></>, data.invoices.map(row => <tr key={row.id}>
      <td><Link href={customerHref(accountNumber, "billing", row.externalId)}>{row.externalId}</Link></td><td><Day value={row.invoiceDate} /></td><td className={number}><Cash value={row.total} /></td><td className={number}><OpenCash value={row.openAmount} /></td><td>{row.status}</td></tr>));
    case "equipment": return data.equipment.length === 0 ? nothing("equipment") : table(<><th>Description</th><th>Installed</th><th>Warranty</th></>, data.equipment.slice(0, SHOWN).map(row => <tr key={row.id}>
      <td>{row.description}</td><td><Day value={row.installedDate} /></td><td><Day value={row.warrantyDate} /></td></tr>));
  }
}
