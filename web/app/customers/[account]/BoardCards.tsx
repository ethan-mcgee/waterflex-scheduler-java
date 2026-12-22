import type { ReactNode } from "react";
import Link from "next/link";
import { customerBalances, customerDeliveries, customerEquipment, customerInvoices, customerServices, customerTransactions, DELIVERED, importedKinds, PERIOD_LABELS } from "@/lib/customerData";
import { dayOf, dueText } from "@/lib/customerDataCore";
import type { CustomerKind } from "@/lib/customerImportCore";
import { customerHref, type CustomerPage } from "@/lib/customerSections";
import { SERVICE_TYPES, serviceType } from "@/lib/customerServicesCore";
import type { BoardCard } from "@/lib/customerBoardCore";
import { Cash, Day, DeliveryTotal, Nothing, Words } from "../values";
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
  const [imported, services, balances, deliveries, transactions, invoices, equipment] = await Promise.all([importedKinds(clientId), customerServices(clientId, accountId), customerBalances(clientId, accountId), customerDeliveries(clientId, accountId),
    customerTransactions(clientId, accountId, ALL, SHOWN), customerInvoices(clientId, accountId, SHOWN), customerEquipment(clientId, accountId)]);
  return { imported, services, balances, deliveries: deliveries.filter(row => row.status !== DELIVERED), transactions, invoices, equipment };
}

const number = styles.number;

export function DataCardBody({ card, data, accountNumber, today }: { card: DataCard; data: Awaited<ReturnType<typeof boardData>>; accountNumber: string; today: string }) {
  const nothing = (kind: CustomerKind) => <Nothing kind={kind} imported={data.imported} />;
  const table = (head: ReactNode, body: ReactNode) => <div className={styles.tablePanel}><table className={styles.table}><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>;
  switch (card) {
    case "services": return data.services.length === 0 ? nothing("services") : table(<><th>Service</th><th>Description</th><th>Start</th><th>Next Date</th></>, data.services.slice(0, SHOWN).map(row => <tr key={row.id}>
      <td><Link href={`${customerHref(accountNumber, "services")}?service=${encodeURIComponent(row.externalId)}`}>{SERVICE_TYPES[serviceType(row.type)]} #{row.externalId}</Link></td><td><Words value={row.description} /></td><td><Day value={row.startDate} /></td><td><Day value={row.nextDate ?? row.nextPaymentDate} /></td></tr>));
    case "balances": return data.balances.length === 0 ? nothing("balances") : table(<><th>Period</th>{["Amount", "0-30", "31-60", "61-90", "91-120", "121-150", "150+"].map(name => <th key={name} className={number}>{name}</th>)}</>, data.balances.map(row => <tr key={row.period}>
      <td>{PERIOD_LABELS[row.period]}</td>{[row.amount, row.days0, row.days31, row.days61, row.days91, row.days121, row.days151].map((value, index) => <td key={index} className={number}><Cash value={value} /></td>)}</tr>));
    case "deliveries": return data.deliveries.length === 0 ? data.imported.has("deliveries") ? <p className={styles.nothing}>No delivery is scheduled.</p> : nothing("deliveries") : table(<><th>Date</th><th>Status</th><th className={number}>Total</th></>, data.deliveries.slice(0, SHOWN).map(row => {
      const due = dueText(dayOf(row.deliveryDate), today);
      return <tr key={row.id}><td><Day value={row.deliveryDate} /> <span className={styles.dueNote} data-late={due.late ? "" : undefined}>{due.text}</span></td><td>{row.status}</td><td className={number}><DeliveryTotal delivery={row} bare /></td></tr>; }));
    case "transactions": return data.transactions.length === 0 ? nothing("transactions") : table(<><th>Date</th><th>Description</th><th>Invoice</th><th className={number}>Total</th></>, data.transactions.map(row => <tr key={row.id}>
      <td><Day value={row.transactionDate} /></td><td>{row.description}</td><td>{row.invoiceNumber ?? <span className={styles.quiet}>Not invoiced</span>}</td><td className={number}><Cash value={row.total} /></td></tr>));
    case "invoices": return data.invoices.length === 0 ? nothing("invoices") : table(<><th>Number</th><th>Status</th><th>Date</th><th className={number}>Total</th></>, data.invoices.map(row => <tr key={row.id}>
      <td><Link href={customerHref(accountNumber, "billing", row.externalId)}>{row.externalId}</Link></td><td>{row.status}</td><td><Day value={row.invoiceDate} /></td><td className={number}><Cash value={row.total} /></td></tr>));
    case "equipment": return data.equipment.length === 0 ? nothing("equipment") : table(<><th>Description</th><th>Owner</th><th>Installed</th></>, data.equipment.slice(0, SHOWN).map(row => <tr key={row.id}>
      <td>{row.description}</td><td><Words value={row.owner} /></td><td><Day value={row.installedDate} /></td></tr>));
  }
}
