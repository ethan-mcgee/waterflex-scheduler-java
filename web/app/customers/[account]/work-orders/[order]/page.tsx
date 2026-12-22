import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, ClipboardX } from "lucide-react";
import { customerHref } from "@/lib/customerSections";
import { neighbours, shortDate, WORK_ORDER_STATES } from "@/lib/customerWorkOrdersCore";
import { customerWorkOrders } from "@/lib/customers";
import { formatTimeRange } from "@/lib/date";
import { money } from "@/lib/moneyCore";
import { finishedReview } from "@/lib/workOrderReviews";
import { Button, EmptyState } from "@/app/portal/ui";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../../CustomerFrame";
import { openCustomer } from "../../../openCustomer";
import { currentBalance } from "../../../orderChoices";
import PrintButton from "../../../PrintButton";
import TicketBalanceButton from "../../../TicketBalanceButton";
import VisitReview from "../../../VisitReview";
import styles from "../../../customers.module.css";

export const dynamic = "force-dynamic";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children ?? <span className={styles.quiet}>Not given</span>}</dd></div>;
}

export default async function CustomerWorkOrderPage({ params }: { params: Promise<{ account: string; order: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version, zone } = opened;
  const { order: asked } = await params;
  const orders = await customerWorkOrders(clientId, customer.id, zone);
  const order = orders.find(item => String(item.orderNumber) === asked);
  const list = customerHref(customer.accountNumber, "work-orders");
  if (order === undefined) return <>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <EmptyState icon={ClipboardX} title="No Such Work Order" actions={<Button href={list}>View Work Orders</Button>}>Account {customer.accountNumber} has no work order {asked}.</EmptyState>
  </>;

  const balance = order.showBalance ? await currentBalance(clientId, customer.id) : null;
  const review = await finishedReview(clientId, order.jobId);
  const { previous, next } = neighbours(orders.map(item => item.orderNumber), order.orderNumber);
  const { visit, workOrder } = order;
  const step = (number: number | null, label: string, content: ReactNode) => number === null ? null
    : <Link href={customerHref(customer.accountNumber, "work-orders", number)} aria-label={`${label} work order, ${number}`}>{content}</Link>;
  return <div data-print-page>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title={`Work Order ${order.orderNumber}`} crumbs={["Work Orders", `Work Order ${order.orderNumber}`]} actions={<>
      {order.state === "SCHEDULED" && visit !== null && visit.metroId !== null
        && <Button variant="outlined" href={`/work-orders/schedule?metroId=${encodeURIComponent(visit.metroId)}&date=${visit.serviceDate}`}>View on Schedule</Button>}
      <TicketBalanceButton accountNumber={customer.accountNumber} jobId={order.jobId} shown={order.showBalance} />
      <PrintButton />
    </>} />
    <nav className={styles.stepper} aria-label="Work orders">
      <Link href={list}><ChevronLeft size={14} aria-hidden />All Work Orders</Link>
      <span>{step(previous, "Previous", <><ChevronLeft size={14} aria-hidden />Previous</>)}<strong>{order.orderNumber}</strong>{step(next, "Next", <>Next<ChevronRight size={14} aria-hidden /></>)}</span>
    </nav>
    <div className={styles.sheet}>
      <dl className={styles.sheetFacts}>
        <Row label="Status">{WORK_ORDER_STATES[order.state]}</Row>
        <Row label="Type">{workOrder.workOrderType}</Row>
        <Row label="Requested">{shortDate(order.requestedOn)}</Row>
        <Row label={order.state === "CANCELLED" ? "Was Scheduled For" : "Scheduled"}>{visit === null ? "Not scheduled" : shortDate(visit.serviceDate)}</Row>
        <Row label="Planned Time">{visit === null ? "Not scheduled" : formatTimeRange(visit.plannedStart, visit.plannedEnd, zone, "en-US")}</Row>
        <Row label="Promised Window">{visit === null ? "Not scheduled" : formatTimeRange(visit.windowStart, visit.windowEnd, zone, "en-US")}</Row>
        <Row label="Technician">{visit === null ? "Not assigned" : visit.technicianName}</Row>
        <Row label="Time Allotted">{workOrder.durationMin} min</Row>
        <Row label="PO Number">{workOrder.purchaseOrder}</Row>
        <Row label="Call First">{workOrder.callFirst === null ? null : workOrder.callFirst ? "Yes" : "No"}</Row>
        {order.showBalance && <Row label="Current Outstanding Balance">{balance === null ? null : money(balance)}</Row>}
      </dl>
      <dl className={styles.sheetText}>
        <Row label="Service Address">{customer.line1}{customer.line2 !== null && `, ${customer.line2}`}, {customer.city}, {customer.state} {customer.postalCode}</Row>
        <Row label="Reason Codes">{workOrder.reasonCodes.map(code => <span key={code.code} className={styles.codeLine}>{code.code} {code.name}</span>)}</Row>
        <Row label="Customer Request">{workOrder.customerRequest}</Row>
        <Row label="Message to Technician">{workOrder.technicianMessage}</Row>
        {order.state === "CANCELLED" && <Row label="Cancellation Reason">{visit?.cancellationReason}</Row>}
      </dl>
      {review !== null && <VisitReview review={review} zone={zone} />}
    </div>
  </div>;
}
