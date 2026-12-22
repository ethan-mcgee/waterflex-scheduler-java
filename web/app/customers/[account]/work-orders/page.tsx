import Link from "next/link";
import { ClipboardList } from "lucide-react";
import { customerHref } from "@/lib/customerSections";
import { todayInTz } from "@/lib/date";
import { shortDate, visitText, WORK_ORDER_STATES } from "@/lib/customerWorkOrdersCore";
import { customerWorkOrders } from "@/lib/customers";
import { customerSeries, seriesChoices } from "@/lib/recurringSeries";
import { CodeLines } from "@/app/work-orders/WorkOrderList";
import { EmptyState, OrderKind } from "@/app/portal/ui";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { AddWorkOrderButton } from "../../AddWorkOrder";
import { NewRecurringButton, RecurringWorkOrders } from "../../RecurringWorkOrders";
import { openCustomer } from "../../openCustomer";
import { workOrderFor } from "../../orderChoices";
import styles from "../../customers.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerWorkOrdersPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version, zone } = opened;
  const [orders, adding, rows, choices] = await Promise.all([customerWorkOrders(clientId, customer.id, zone), workOrderFor(clientId, customer, zone), customerSeries(clientId, customer.id), seriesChoices(clientId)]);
  const recurring = { accountNumber: adding.accountNumber, who: adding.who, today: todayInTz(zone), choices };
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Work Orders" actions={<><AddWorkOrderButton {...adding} /><NewRecurringButton {...recurring} /></>} />
    {orders.length === 0 ? <EmptyState icon={ClipboardList} title="No Work Orders">This customer has had no work order in the portal.</EmptyState>
      : <div className={styles.tablePanel}><table className={styles.table}>
        <thead><tr><th>Order</th><th>Type</th><th>Requested</th><th>Status</th><th>Date</th><th>Technician</th><th>Reason Codes</th><th>Result Codes</th></tr></thead>
        <tbody>{orders.map(order => <tr key={order.jobId} data-order={order.orderNumber}>
          <td><Link href={customerHref(customer.accountNumber, "work-orders", order.orderNumber)}>{order.orderNumber}</Link></td>
          <td><OrderKind codes={order.workOrder.reasonCodes} type={order.workOrder.workOrderType} none="Not given" /></td>
          <td>{shortDate(order.requestedOn)}</td>
          <td><span className={styles.state} data-state={order.state}>{WORK_ORDER_STATES[order.state]}</span></td>
          <td className={styles.short}>{visitText(order.state, order.visit?.serviceDate ?? null)}</td>
          <td className={styles.short}>{order.visit?.technicianName ?? <span className={styles.quiet}>Not assigned</span>}</td>
          <td>{order.workOrder.reasonCodes.map(code => <span key={code.code} className={styles.codeLine}>{code.code} {code.name}</span>)}</td>
          <td><CodeLines codes={order.resultCodes} none="None yet" /></td>
        </tr>)}</tbody>
      </table></div>}
    <RecurringWorkOrders {...recurring} rows={rows} />
  </>;
}
