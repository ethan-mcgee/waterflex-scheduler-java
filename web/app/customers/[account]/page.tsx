import Link from "next/link";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { contactOf } from "@/lib/accountLookup";
import { activeClient } from "@/lib/activeClient";
import { BOARD_COOKIE, boardCard, boardLayout, rememberedBoard, type BoardCard } from "@/lib/customerBoardCore";
import { deliveryChoices } from "@/lib/customerDeliveries";
import { customerHref, type CustomerPage } from "@/lib/customerSections";
import { shortDate, WORK_ORDER_STATES } from "@/lib/customerWorkOrdersCore";
import { customerActivities, customerTasks, customerWorkOrders, type CustomerWorkOrder } from "@/lib/customers";
import { todayInTz } from "@/lib/date";
import { formatStoredPhone } from "@/lib/phone";
import { leadCategory } from "@/lib/reasonCodeCategories";
import { workOrderLabel } from "@/lib/workOrdersDayCore";
import { clock } from "@/app/dispatch/format";
import CustomerLive from "@/app/customers/CustomerLive";
import { CategoryTag } from "@/app/portal/ui";
import { CUSTOMER_TOPICS, CustomerCrumbs, customerName, DemoTag, NoCustomer } from "../CustomerFrame";
import { AddDeliveryButton } from "../AddDelivery";
import { AddWorkOrderButton } from "../AddWorkOrder";
import { openCustomer } from "../openCustomer";
import { workOrderFor } from "../orderChoices";
import { boardData, cardCount, DATA_CARDS, DataCardBody, isDataCard } from "./BoardCards";
import CustomerHeader from "./CustomerHeader";
import CustomerMap from "./CustomerMap";
import CustomizeBoard from "./CustomizeBoard";
import TasksAndActivities from "./TasksAndActivities";
import styles from "../customers.module.css";

export const dynamic = "force-dynamic";

/** How many work orders the board's card lists; the Work Orders page has them all. */
const BOARD_ORDERS = 4;

function Card({ card, wide, count, href, add, children }: { card: BoardCard; wide: boolean; count?: number; href?: string; add?: ReactNode; children: ReactNode }) {
  const { label } = boardCard(card);
  return (
    <section className={wide ? styles.wide : undefined} aria-label={label} data-board-card={card}>
      <div className={styles.listHead}><h2>{label}{count !== undefined && count > 0 && <span className={styles.count}>{count}</span>}</h2>
        <span className={styles.cardActions}>{add}{href !== undefined && <Link href={href}>View Details<span className="sr-only"> of {label}</span></Link>}</span></div>
      {children}
    </section>
  );
}

function OpenWorkOrders({ orders, accountNumber, zone }: { orders: CustomerWorkOrder[]; accountNumber: string; zone: string }) {
  return (
    <div className={styles.tablePanel}><table className={styles.table}>
      <thead><tr><th>Scheduled</th><th>Technician</th><th>Call Reason</th></tr></thead>
      <tbody>{orders.map(order => <tr key={order.jobId}>
        <td><Link href={customerHref(accountNumber, "work-orders", order.orderNumber)}>
          {order.visit === null ? WORK_ORDER_STATES[order.state] : `${shortDate(order.visit.serviceDate)} ${clock(order.visit.plannedStart, zone)}`}</Link></td>
        <td>{order.visit?.technicianName ?? "Not assigned"}</td>
        <td>{workOrderLabel(order.workOrder)}<small><CategoryTag category={leadCategory(order.workOrder.reasonCodes)} /></small></td>
      </tr>)}</tbody>
    </table></div>
  );
}

export default async function CustomerBoardPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version, zone } = opened;
  const [client, orders, tasks, activities, store, data, order, choices] = await Promise.all([activeClient(), customerWorkOrders(clientId, customer.id, zone), customerTasks(clientId, customer.id, zone),
    customerActivities(clientId, customer.id), cookies(), boardData(clientId, customer.id),
    workOrderFor(clientId, customer, zone), deliveryChoices(clientId, customer.id)]);
  const board = rememberedBoard(store.get(BOARD_COOKIE)?.value);
  const open = orders.filter(order => order.state !== "COMPLETED" && order.state !== "CANCELLED");
  const { phone, email } = contactOf(customer);
  const today = todayInTz(zone);
  const href = (page: CustomerPage) => customerHref(customer.accountNumber, page);

  const card = (key: BoardCard, wide: boolean) => {
    if (key === "work-orders") return <Card key={key} card={key} wide={wide} count={open.length} href={href("work-orders")} add={<AddWorkOrderButton compact {...order} />}>
      {open.length === 0 ? <p className={styles.nothing}>No open work orders.{orders.length > 0 && ` ${orders.length} finished or cancelled.`}</p>
        : <OpenWorkOrders orders={open.slice(0, BOARD_ORDERS)} accountNumber={customer.accountNumber} zone={zone} />}</Card>;
    if (key === "map") return <Card key={key} card={key} wide={wide} href={href("map")}>
      {customer.location === null ? <p className={styles.nothing}>WaterFlex has no location for this account.</p>
        : <div className={styles.boardMap}><CustomerMap pin={customer.location} label={`Map of ${customerName(customer)}'s address`} /></div>}</Card>;
    if (!isDataCard(key)) throw new Error(`The board has no card ${key}`);
    return <Card key={key} card={key} wide={wide} count={cardCount(key, data)} href={href(DATA_CARDS[key])}
      add={key === "deliveries" && <AddDeliveryButton compact accountNumber={customer.accountNumber} who={order.who} today={today} choices={choices} />}><DataCardBody card={key} data={data} accountNumber={customer.accountNumber} today={today} /></Card>;
  };

  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <div className={styles.board}>
      <div className={styles.boardMain}>
        <div className={styles.boardTop}><CustomerCrumbs accountNumber={customer.accountNumber} page={["Customer Board"]} /><CustomizeBoard board={board} /></div>
        <CustomerHeader title={<>Acct {customer.accountNumber} <span className={styles.titleRule}>|</span> {customerName(customer)}</>} tag={customer.demo && <DemoTag />} editHref={href("details")}>
          <dl className={styles.headerFacts}>
            <div><dt>Address</dt><dd>{customer.line1}{customer.line2 !== null && `, ${customer.line2}`}<br />{customer.city}, {customer.state} {customer.postalCode}</dd></div>
            <div><dt>Phone & Email</dt><dd>{phone === null ? "No phone on file" : formatStoredPhone(phone)}<br />{email ?? "No email on file"}</dd></div>
            <div><dt>Company & Branch</dt><dd>{client.name}<br /><span className={styles.quiet}>Branch not given</span></dd></div>
          </dl>
          {customer.profile.remark !== null && <div className={styles.remark}><h2>Remark</h2><p>{customer.profile.remark}</p></div>}
        </CustomerHeader>
        <div className={styles.boardGrid}>{boardLayout(board).map(({ key, wide }) => card(key, wide))}</div>
      </div>
      <TasksAndActivities accountNumber={customer.accountNumber} who={`${customerName(customer)}, Account ${customer.accountNumber}`} tasks={tasks} activities={activities}
        today={today} zone={zone} placement="column" />
    </div>
  </>;
}
