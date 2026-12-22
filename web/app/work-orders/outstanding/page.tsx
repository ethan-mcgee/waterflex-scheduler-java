import { Building2, CircleCheck } from "lucide-react";
import { activeClient } from "@/lib/activeClient";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { liveVersion } from "@/lib/liveVersion";
import { addressQuery } from "@/lib/customerDataCore";
import { nextOutstandingAt, notOutstanding, openReview, outstandingWorkOrders } from "@/lib/workOrderReviews";
import { pageNumber } from "@/lib/workOrderReviewCore";
import { Button, EmptyState, PageHeader } from "@/app/portal/ui";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS } from "@/app/customers/CustomerFrame";
import WorkOrderList, { Pager } from "../WorkOrderList";
import RefreshAt from "./RefreshAt";
import ReviewWindow from "./ReviewWindow";
import styles from "@/app/customers/customers.module.css";

export const dynamic = "force-dynamic";

const HERE = "/work-orders/outstanding";
/** The list's address, with a work order's review open over it when one is named. */
const address = (page: number, review: number | null = null) => `${HERE}${addressQuery({ page: page > 1 ? String(page) : null, review: review === null ? null : String(review) })}`;

export default async function OutstandingWorkOrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = await searchParams, clientId = (await activeClient()).id;
  const read = (name: string) => { const value = asked[name]; return typeof value === "string" ? value : undefined; };
  // Read before the work orders, so a change made between the reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const header = <><LiveData topics={CUSTOMER_TOPICS} version={version} />
    <PageHeader crumbs={["Work Orders", "Outstanding"]} title="Outstanding Work Orders" description="Visits whose planned time has passed. Review what was done, then finalize the work order to move it to the archive." /></>;
  const zone = await clientTimeZone(clientId);
  if (zone === null) return <>{header}<EmptyState icon={Building2} title="No Branch Yet" actions={<Button href="/branches">Add a Branch</Button>}>This dealership has no branch, so its time zone is unknown and dates cannot be shown.</EmptyState></>;

  const now = new Date(), number = /^[1-9]\d{0,8}$/.test(read("review") ?? "") ? Number(read("review")) : null;
  const [list, nextAt, review] = await Promise.all([outstandingWorkOrders(clientId, zone, pageNumber(read), now), nextOutstandingAt(clientId, now), number === null ? null : openReview(clientId, number, zone, now)]);
  const gone = number !== null && review === null ? await notOutstanding(clientId, number) : null;
  return <>{header}
    <RefreshAt at={nextAt} />
    {list.total === 0 ? <EmptyState icon={CircleCheck} title="No Outstanding Work Orders">Every visit whose time has passed is finalized. A visit appears here once its planned time is over.</EmptyState> : <>
      <WorkOrderList orders={list.orders} noResult="" status={order => <span className={styles.state} data-state={order.reviewed ? "FOLLOW_UP" : "SCHEDULED"}>{order.reviewed ? "Draft Saved" : "To Review"}</span>}
        action={order => <Button variant="text" href={address(list.page, order.orderNumber)}>Review & Finalize<span className="sr-only"> work order {order.orderNumber}</span></Button>} />
      <Pager list={list} href={page => address(page)} /></>}
    <ReviewWindow review={review} gone={gone} back={address(list.page)} />
  </>;
}
