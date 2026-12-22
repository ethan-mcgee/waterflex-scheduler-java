import { Archive, Building2 } from "lucide-react";
import { activeClient } from "@/lib/activeClient";
import { clientTimeZone } from "@/lib/clientTimeZone";
import { liveVersion } from "@/lib/liveVersion";
import { archiveChoices, archivedWorkOrders } from "@/lib/workOrderReviews";
import { archiveFilter, archiveQuery, pageNumber, type ArchiveFilter } from "@/lib/workOrderReviewCore";
import { Button, EmptyState, PageHeader } from "@/app/portal/ui";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS } from "@/app/customers/CustomerFrame";
import PrintButton from "@/app/customers/PrintButton";
import { EmailButton } from "@/app/customers/values";
import WorkOrderList, { Pager } from "../WorkOrderList";
import ArchiveFilters from "./ArchiveFilters";
import styles from "@/app/customers/customers.module.css";

export const dynamic = "force-dynamic";

const HERE = "/work-orders/archive";
const title = "Work Orders Archive", crumbs = ["Work Orders", "Archive"];

export default async function WorkOrderArchivePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = await searchParams, clientId = (await activeClient()).id;
  const read = (name: string) => { const value = asked[name]; return typeof value === "string" ? value : undefined; };
  // Read before the work orders, so a change made between the reads reloads the page once rather than being missed.
  const version = await liveVersion(clientId);
  const live = <LiveData topics={CUSTOMER_TOPICS} version={version} />;
  const zone = await clientTimeZone(clientId);
  if (zone === null) return <>{live}<PageHeader crumbs={crumbs} title={title} />
    <EmptyState icon={Building2} title="No Branch Yet" actions={<Button href="/branches">Add a Branch</Button>}>This dealership has no branch, so its time zone is unknown and dates cannot be shown.</EmptyState></>;

  const choices = await archiveChoices(clientId), given = archiveFilter(read);
  // A technician or type this dealership's archive does not have is left open, so the filters always say what is shown.
  const filter: ArchiveFilter = { ...given, technician: choices.technicians.some(item => item.id === given.technician) ? given.technician : null, type: given.type !== null && choices.types.includes(given.type) ? given.type : null };
  const list = await archivedWorkOrders(clientId, zone, filter, pageNumber(read));
  const filtered = Object.values(filter).some(value => value !== null);
  if (list.total === 0 && !filtered) return <>{live}<PageHeader crumbs={crumbs} title={title} />
    <EmptyState icon={Archive} title="No Completed Work Orders" actions={<Button href="/work-orders/outstanding">View Outstanding</Button>}>A work order moves here once its review is finalized.</EmptyState></>;
  return <div data-print-page>{live}
    <PageHeader crumbs={crumbs} title={title} actions={<div className={styles.headerActions}>
      <a href={`/api/work-orders/archive${archiveQuery(filter)}`} download>Export</a><PrintButton /><EmailButton>Email PDF</EmailButton></div>} />
    <div className={styles.panel}><ArchiveFilters here={HERE} filter={filter} technicians={choices.technicians} types={choices.types} />
    <WorkOrderList bordered orders={list.orders} noResult="No completed work order matches these filters." status={() => <span className={styles.state} data-state="COMPLETED">Completed</span>} />
    <Pager list={list} href={page => `${HERE}${archiveQuery(filter, page)}`} /></div>
  </div>;
}
