import type { ReactNode } from "react";
import Link from "next/link";
import { Check } from "lucide-react";
import { customerBalances, customerBilling, customerDeliveries, customerEquipment, customerInvoices, customerServices, customerTransactions, DELIVERED, historyCounts, importedKinds } from "@/lib/customerData";
import { dayOf, dueText, pastDueCents } from "@/lib/customerDataCore";
import type { CustomerKind } from "@/lib/customerImportCore";
import { customerHref, type CustomerPage } from "@/lib/customerSections";
import { SERVICE_TYPES, serviceType } from "@/lib/customerServicesCore";
import type { BoardCard } from "@/lib/customerBoardCore";
import { money, storedCents, type StoredDecimal } from "@/lib/moneyCore";
import { SERVICE_ICONS } from "../serviceIcons";
import { Cash, Day, DeliveryTotal, Fact, Facts, Nothing, OpenCash, Quantity, UnitPrice, Words } from "../values";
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

/** The facts that matter most for a kind of service, small and side by side. */
function ServiceDetails({ service }: { service: BoardData["services"][number] }) {
  const type = serviceType(service.type);
  const facts: readonly (readonly [string, ReactNode])[] = type === "CONTRACT"
    ? [["Payment", <Cash key="payment" value={service.paymentAmount} />], ["Remaining Balance", <Cash key="remaining" value={service.remainingBalance} />], ["Next Payment", <Day key="next" value={service.nextPaymentDate} />]]
    : [...(type === "DELIVERY" ? [] : [["Rate", <UnitPrice key="rate" value={service.rate} />]] as const), [type === "RENTAL" ? "Next Date" : "Next Delivery", <Day key="next" value={service.nextDate} />], ["Frequency", <Words key="frequency" value={service.frequency} />]];
  return <dl className={styles.miniFacts}>{[["Start", <Day key="start" value={service.startDate} />] as const, ...facts].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

/** What the customer owes and last paid. The aging table itself is on Billing & Statements. */
function BalanceFacts({ balances, billing }: Pick<BoardData, "balances" | "billing">) {
  const now = balances.find(row => row.period === "CURRENT_BALANCE"), last = balances.find(row => row.period === "LAST_STATEMENT");
  const late = now === undefined ? null : pastDueCents([now.days31, now.days61, now.days91, now.days121, now.days151].map(storedCents));
  const cash = (value: StoredDecimal | null | undefined) => <Cash value={value ?? null} />;
  return <div className={styles.panel}><Facts>
    <Fact label="Outstanding">{cash(now?.amount)}</Fact><Fact label="Current">{cash(now?.days0)}</Fact>
    <Fact label="Past Due">{late === null ? <Words value={null} /> : <span className={late > 0 ? styles.credit : undefined}>{money(late)}</span>}</Fact>
    <Fact label="Last Statement">{cash(last?.amount)}</Fact>
    <Fact label="Last Payment Date & Amount">{billing === null ? <Words value={null} /> : <><Day value={billing.lastPaymentDate} />, <Cash value={billing.lastPaymentAmount} /></>}</Fact>
  </Facts></div>;
}

export function DataCardBody({ card, data, accountNumber, today }: { card: DataCard; data: BoardData; accountNumber: string; today: string }) {
  const nothing = (kind: CustomerKind) => <Nothing kind={kind} imported={data.imported} />;
  const table = (head: ReactNode, body: ReactNode) => <div className={styles.tablePanel}><table className={styles.table}><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>;
  const blank = <span className={styles.quiet} aria-label="Not given">-</span>;
  switch (card) {
    case "services": return data.services.length === 0 ? nothing("services") : table(<><th>Type</th><th>Description</th><th>Details</th></>, data.services.slice(0, SHOWN).map(row => { const type = serviceType(row.type), Icon = SERVICE_ICONS[type]; return <tr key={row.id}>
      <td className={styles.withIcon}><Icon size={15} aria-hidden /><Link href={`${customerHref(accountNumber, "services")}?service=${encodeURIComponent(row.externalId)}`}>{SERVICE_TYPES[type]} #{row.externalId}</Link></td><td><Words value={row.description} /></td><td><ServiceDetails service={row} /></td></tr>; }));
    case "balances": return data.balances.length === 0 ? nothing("balances") : <BalanceFacts balances={data.balances} billing={data.billing} />;
    case "deliveries": return data.deliveries.length === 0 ? data.imported.has("deliveries") ? <p className={styles.nothing}>No delivery is scheduled.</p> : nothing("deliveries") : table(<><th>Date</th><th>Truck</th><th>Products</th><th>Status</th><th className={number}>Total</th></>, data.deliveries.slice(0, SHOWN).map(row => {
      const due = dueText(dayOf(row.deliveryDate), today), [first] = row.lines;
      return <tr key={row.id}><td><Day value={row.deliveryDate} /><small className={styles.dueNote} data-late={due.late ? "" : undefined}>{due.text}</small></td><td>{row.truck ?? blank}</td>
        <td>{first === undefined ? blank : <>{first.description}{row.lines.length > 1 && <small>and {row.lines.length - 1} more</small>}</>}</td><td>{row.status}</td><td className={number}><DeliveryTotal delivery={row} bare /></td></tr>; }));
    case "transactions": return data.transactions.length === 0 ? nothing("transactions") : table(<><th>Date</th><th>Description</th><th>Invoice</th><th className={number}>Quantity</th><th className={number}>Unit Price</th><th>Billed</th><th className={number}>Total</th></>, data.transactions.map(row => <tr key={row.id}>
      <td><Day value={row.transactionDate} /></td><td>{row.description}</td><td>{row.invoiceNumber ?? <span className={styles.quiet}>Not invoiced</span>}</td><td className={number}>{row.quantity === null ? blank : <Quantity value={row.quantity} />}</td>
      <td className={number}>{row.unitPrice === null ? blank : <UnitPrice value={row.unitPrice} />}</td><td>{row.billed === null ? blank : row.billed ? <Check size={14} aria-label="Billed" /> : "No"}</td><td className={number}><Cash value={row.total} /></td></tr>));
    case "invoices": return data.invoices.length === 0 ? nothing("invoices") : table(<><th>Number</th><th>Status</th><th>Date</th><th className={number}>Open</th><th className={number}>Total</th></>, data.invoices.map(row => <tr key={row.id}>
      <td><Link href={customerHref(accountNumber, "billing", row.externalId)}>{row.externalId}</Link></td><td>{row.status}</td><td><Day value={row.invoiceDate} /></td><td className={number}><OpenCash value={row.openAmount} /></td><td className={number}><Cash value={row.total} /></td></tr>));
    case "equipment": return data.equipment.length === 0 ? nothing("equipment") : table(<><th>Description</th><th>Owner</th><th>Installed</th><th>Warranty</th></>, data.equipment.slice(0, SHOWN).map(row => <tr key={row.id}>
      <td>{row.description}</td><td><Words value={row.owner} /></td><td><Day value={row.installedDate} /></td><td><Day value={row.warrantyDate} /></td></tr>));
  }
}
