import Link from "next/link";
import { Repeat, SearchX } from "lucide-react";
import { dueText } from "@/lib/customerDataCore";
import { customerHref } from "@/lib/customerSections";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { groupByDue } from "@/lib/outreachCore";
import type { DemandBranch, DemandSeries } from "@/lib/recurringDemand";
import { repeatText } from "@/lib/recurringPlanCore";
import { PanelEmpty } from "@/app/customers/PanelEmpty";
import { Button, Panel } from "@/app/portal/ui";
import { SeriesStatus, SeriesType } from "./SeriesTags";
import { customerOf } from "./labels";
import outreach from "./outreach/outreach.module.css";
import styles from "./recurring.module.css";

/** Said on both tabs when the dealership has no recurring work order at all. */
export function NoSeries() {
  return <PanelEmpty icon={Repeat} title="No Recurring Work Orders Yet" actions={<Button variant="outlined" href="/customers">Find a Customer</Button>}>
    Create one from a customer&apos;s Work Orders page, and it is planned here.</PanelEmpty>;
}

/** Every active series by when it is next due, with its branch and where its due visit stands. `total` counts them before the filters. */
export default function SeriesList({ series, total, branches, types, today, onClear }: {
  series: readonly DemandSeries[]; total: number; branches: readonly DemandBranch[]; types: readonly string[]; today: string; onClear: () => void;
}) {
  const row = (item: DemandSeries) => { const due = dueText(item.dueDate, today); return <tr key={item.id} data-series-row={item.id}>
    <td><Link href={customerHref(item.accountNumber, "work-orders")}>{customerOf(item)}</Link><small>Acct {item.accountNumber}, {item.place}</small></td>
    <td>{item.addressLine}</td>
    <td><SeriesType series={item} types={types} /><span className={outreach.service}>{item.codes.map(code => code.name).join(", ")}</span>{item.template !== null && <small>Template: {item.template.name}</small>}</td>
    <td className={styles.short}>{repeatText(item.intervalUnit, item.intervalCount)}{item.prefers !== null && <small>Prefers {item.prefers}</small>}</td>
    <td className={styles.short}>{item.lastVisitDate === null ? <span className={outreach.quiet}>Not recorded</span> : shortDate(item.lastVisitDate)}</td>
    <td className={styles.short}>{shortDate(item.dueDate)}<small data-problem={due.late || undefined}>{due.text}</small></td>
    <td>{item.branchId === null ? item.location === null ? "None: no WaterFlex coordinates" : "None: outside every service area"
      : branches.find(branch => branch.id === item.branchId)?.name ?? "Unknown branch"}</td>
    <td className={styles.short}><SeriesStatus series={item} /></td>
  </tr>; };
  return <Panel className={outreach.list} label="Recurring Work Orders">
    <div className={outreach.head}><div><h2>Recurring Work Orders<span>{series.length}</span></h2><p>Next due first. Open a customer to change or end theirs.</p></div></div>
    {total === 0 ? <NoSeries /> : series.length === 0 ? <PanelEmpty icon={SearchX} title="No Recurring Work Orders Match These Filters" actions={<Button variant="outlined" onClick={onClear}>Clear Filters</Button>}>
      None of the {total} recurring work orders match.</PanelEmpty>
      : <div className={outreach.scroll}><table className={outreach.table}>
        <thead><tr><th>Customer</th><th>Address</th><th>Service</th><th>Repeats</th><th>Last Visit</th><th>Next Due</th><th>Branch</th><th>Status</th></tr></thead>
        {groupByDue(series, today).map(group => <tbody key={group.key} data-group={group.key}>
          <tr className={outreach.group}><th colSpan={8} scope="rowgroup" data-tone={group.tone ?? undefined}>{group.label}<span>{group.rows.length}</span></th></tr>
          {group.rows.map(row)}
        </tbody>)}
      </table></div>}
  </Panel>;
}
