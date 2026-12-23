import type { ReactNode } from "react";
import { ClipboardX } from "lucide-react";
import { customerHref } from "@/lib/customerSections";
import { neighbours, shortDate, visitText, WORK_ORDER_STATES } from "@/lib/customerWorkOrdersCore";
import { customerWorkOrders } from "@/lib/customers";
import { formatTimeRange } from "@/lib/date";
import { money } from "@/lib/moneyCore";
import { shownMinutes } from "@/lib/reasonCodesCore";
import { finishedReview } from "@/lib/workOrderReviews";
import { Button, EmptyState, OrderKind } from "@/app/portal/ui";
import { CodeLines } from "@/app/work-orders/WorkOrderList";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, CustomerCrumbs, NoCustomer, SheetBar, SheetHead } from "../../../CustomerFrame";
import { openCustomer } from "../../../openCustomer";
import { currentBalance } from "../../../orderChoices";
import PrintButton from "../../../PrintButton";
import TicketBalanceButton from "../../../TicketBalanceButton";
import VisitReview, { VisitItems } from "../../../VisitReview";
import styles from "../../../customers.module.css";

export const dynamic = "force-dynamic";

/** One value; `span` is how many of the sheet's six columns it takes, and "rest" is all but the first, beside a list of codes. */
function Row({ label, span, children }: { label: string; span?: "first" | "2" | "3" | "rest"; children: ReactNode }) {
  return <div data-span={span}><dt>{label}</dt><dd>{children ?? <span className={styles.quiet}>Not given</span>}</dd></div>;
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
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <EmptyState icon={ClipboardX} title="No Such Work Order" actions={<Button href={list}>View Work Orders</Button>}>Account {customer.accountNumber} has no work order {asked}.</EmptyState>
  </>;

  const balance = order.showBalance ? await currentBalance(clientId, customer.id) : null;
  const review = await finishedReview(clientId, order.jobId);
  const { previous, next } = neighbours(orders.map(item => item.orderNumber), order.orderNumber);
  const { visit, workOrder } = order;
  return <div data-print-page>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerCrumbs accountNumber={customer.accountNumber} page={["Work Orders", `Work Order ${order.orderNumber}`]} />
    <SheetBar list={list} what="work order" number={String(order.orderNumber)} previous={previous === null ? null : String(previous)} next={next === null ? null : String(next)}
      href={number => customerHref(customer.accountNumber, "work-orders", number)} actions={<>
        {order.state === "SCHEDULED" && visit !== null && visit.metroId !== null
          && <Button variant="text" href={`/work-orders/schedule?metroId=${encodeURIComponent(visit.metroId)}&date=${visit.serviceDate}`}>View on Schedule</Button>}
        <TicketBalanceButton accountNumber={customer.accountNumber} jobId={order.jobId} shown={order.showBalance} />
        <PrintButton />
      </>} />
    <div className={styles.sheet}>
      <SheetHead customer={customer} title={`Work Order ${order.orderNumber}`} />
      <dl className={styles.sheetGrid}>
        <Row label="Type"><OrderKind codes={workOrder.reasonCodes} type={workOrder.workOrderType} none="Not given" /></Row>
        <Row label="Requested">{shortDate(order.requestedOn)}</Row>
        <Row label={order.state === "CANCELLED" ? "Was Scheduled For" : "Scheduled"}>{visit === null ? "Not scheduled" : shortDate(visit.serviceDate)}</Row>
        <Row label="Status">{order.state === "COMPLETED" && visit !== null ? visitText(order.state, visit.serviceDate) : WORK_ORDER_STATES[order.state]}</Row>
        <Row label="Planned Time">{visit === null ? "Not scheduled" : formatTimeRange(visit.plannedStart, visit.plannedEnd, zone, "en-US")}</Row>
        <Row label="Promised Window">{visit === null ? "Not scheduled" : formatTimeRange(visit.windowStart, visit.windowEnd, zone, "en-US")}</Row>
        <Row label="Technician">{visit === null ? "Not assigned" : visit.technicianName}</Row>
        <Row label="PO Number">{workOrder.purchaseOrder}</Row>
        <Row label="Time Allotted">{shownMinutes(workOrder)} min</Row>
        <Row label="Message to Technician" span="3">{workOrder.technicianMessage}</Row>
        <Row label="Service Address" span="2">{customer.line1}{customer.line2 !== null && `, ${customer.line2}`}, {customer.city}, {customer.state} {customer.postalCode}</Row>
        <Row label="Call First">{workOrder.callFirst === null ? null : workOrder.callFirst ? "Yes" : "No"}</Row>
        {order.showBalance && <Row label="Current Outstanding Balance">{balance === null ? null : money(balance)}</Row>}
        {order.state === "CANCELLED" && <Row label="Cancellation Reason" span="2">{visit?.cancellationReason}</Row>}
        <Row label="Reason Codes" span="first"><CodeLines codes={workOrder.reasonCodes} none="Not given" /></Row>
        <Row label="Customer Request" span="rest">{workOrder.customerRequest}</Row>
      </dl>
      {review !== null && <VisitReview review={review} zone={zone} />}
    </div>
    {review !== null && <VisitItems review={review} />}
  </div>;
}
