import Link from "next/link";
import type { ReactNode } from "react";
import { customerHref } from "@/lib/customerSections";
import { shortDate, visitText } from "@/lib/customerWorkOrdersCore";
import type { ListedWorkOrder, WorkOrderPage } from "@/lib/workOrderReviews";
import type { CodeRef } from "@/lib/reasonCodeCategories";
import { OrderKind } from "@/app/portal/ui";
import { scheduleHref } from "./schedule/scheduleHref";
import styles from "@/app/customers/customers.module.css";

/** Reason or result codes, one to a line. */
export function CodeLines({ codes, none }: { codes: readonly CodeRef[]; none: string }) {
  return codes.length === 0 ? <span className={styles.quiet}>{none}</span> : codes.map(code => <span key={code.code} className={styles.codeLine}>{code.code} {code.name}</span>);
}

/** The work order's own page, under its customer; one booked from a typed address has none, so its day on the schedule. */
function orderHref({ accountNumber, orderNumber, visit }: ListedWorkOrder): string | null {
  if (accountNumber !== null) return customerHref(accountNumber, "work-orders", orderNumber);
  return visit === null || visit.metroId === null ? null : scheduleHref({ metroId: visit.metroId, view: "day", date: visit.serviceDate });
}

/** The table the Outstanding and Archive pages share; `action` adds a last column, and `bordered` draws its border on a panel that is already white. */
export default function WorkOrderList({ orders, status, noResult, action, bordered = false }: {
  orders: readonly ListedWorkOrder[]; status: (order: ListedWorkOrder) => ReactNode; noResult: string; action?: (order: ListedWorkOrder) => ReactNode; bordered?: boolean;
}) {
  return <div className={styles.tablePanel}><table className={bordered ? `${styles.table} ${styles.bordered} ${styles.plainHead}` : styles.table}>
    <thead><tr><th>Order</th><th>Customer</th><th>Type</th><th>Requested</th><th>Status</th><th>Date</th><th>Technician</th><th>Reason Codes</th><th>Result Codes</th>
      {action !== undefined && <th><span className="sr-only">Actions</span></th>}</tr></thead>
    <tbody>{orders.map(order => {
      const href = orderHref(order);
      return <tr key={order.jobId} data-order={order.orderNumber}>
        <td>{href === null ? order.orderNumber : <Link href={href}>{order.orderNumber}</Link>}</td>
        <td>{order.customer}</td>
        <td><OrderKind codes={order.workOrder.reasonCodes} type={order.workOrder.workOrderType} none="Not given" /></td>
        <td className={styles.short}>{shortDate(order.requestedOn)}</td>
        <td>{status(order)}</td>
        <td className={styles.short}>{visitText(order.state, order.visit?.serviceDate ?? null)}</td>
        <td className={styles.short}>{order.visit?.technicianName ?? <span className={styles.quiet}>Not assigned</span>}</td>
        <td><CodeLines codes={order.workOrder.reasonCodes} none="Not given" /></td>
        <td><CodeLines codes={order.resultCodes} none="None yet" /></td>
        {action !== undefined && <td><span className={styles.cardActions}>{action(order)}</span></td>}
      </tr>;
    })}</tbody>
  </table>{orders.length === 0 && <p className={styles.quiet} role="status">{noResult}</p>}</div>;
}

/** Which page of a long list is shown, with a way to the ones beside it. */
export function Pager({ list: { page, pages, total }, href }: { list: WorkOrderPage; href: (page: number) => string }) {
  if (pages === 1) return null;
  return <nav className={styles.stepper} aria-label="Pages of work orders">
    <span>{page > 1 && <Link href={href(page - 1)}>Previous</Link>}<strong>Page {page} of {pages}</strong>{page < pages && <Link href={href(page + 1)}>Next</Link>}</span>
    <span>{total} work orders</span>
  </nav>;
}
