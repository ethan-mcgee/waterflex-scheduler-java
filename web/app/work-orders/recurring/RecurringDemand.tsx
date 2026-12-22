"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MapPin } from "lucide-react";
import { errorMessage, readResponse, reservationResult } from "@/lib/contracts";
import { clockLabel } from "@/lib/workOrdersDayCore";
import { dueText } from "@/lib/customerDataCore";
import { customerHref } from "@/lib/customerSections";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { demandCell, hoursLabel, inArea, isBooked, longestFit, weekLabel, weekdays } from "@/lib/recurringDemandCore";
import type { DemandData, DemandDay, DemandSeries } from "@/lib/recurringDemand";
import { Button, FilterBar, Panel } from "@/app/portal/ui";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { SelectField, TextField } from "@/app/portal/ui/fields";
import RecurringTabs from "./RecurringTabs";
import SeriesList, { NoSeries } from "./SeriesList";
import { SeriesStatus, SeriesType } from "./SeriesTags";
import ReservationActions from "./ReservationActions";
import { customerOf, dayLabel } from "./labels";
import styles from "./recurring.module.css";

interface Filters { type: string; branch: string; place: string; template: string }
const NO_FILTERS: Filters = { type: "", branch: "", place: "", template: "" };

function matches(series: DemandSeries, filters: Filters): boolean {
  if (filters.type !== "" && series.workOrderType !== filters.type) return false;
  if (filters.branch !== "" && series.branchId !== filters.branch) return false;
  if (filters.template !== "" && series.template?.id !== filters.template) return false;
  const place = filters.place.trim().toLowerCase();
  return place === "" || series.place.toLowerCase().includes(place);
}

/** The longest visit a day still takes, which its lunch can make shorter than its free time. */
function longestLabel(item: DemandDay): string {
  const longest = longestFit(item.free, item.lunch);
  return longest < 60 ? `${longest} min` : hoursLabel(longest);
}

/**
 * Recurring work orders: the demand grid (due customers by branch and week against free technician time), the
 * selected week's schedule, and reserving times for the customers still open. Reservations are planning marks the
 * scheduler does not see yet; booking one takes its work order in, to be placed on the calendar.
 */
export default function RecurringDemand({ data, types: allTypes, tab, template }: { data: DemandData; types: readonly string[]; tab: "demand" | "list"; template: string }) {
  const router = useRouter();
  const [filters, setFilters] = useState<Filters>({ ...NO_FILTERS, template });
  const [selected, setSelected] = useState<{ branchId: string; week: string } | null>(null);
  const series = useMemo(() => data.series.filter(item => matches(item, filters)), [data.series, filters]);
  const types = [...new Set(data.series.flatMap(item => item.workOrderType === null ? [] : [item.workOrderType]))].sort();
  const templates = new Map(data.series.flatMap(item => item.template === null ? [] : [[item.template.id, item.template.name] as const]));
  // A template that no series uses any more stays the filter it was opened with, so the list says there are none.
  if (filters.template !== "" && !templates.has(filters.template)) templates.set(filters.template, "Not used now");
  const branches = data.branches.filter(branch => filters.branch === "" || branch.id === filters.branch);
  const unbranched = series.filter(item => item.branchId === null).length;
  const beyond = series.filter(item => item.branchId !== null && item.week === null).length;
  const selectedBranch = selected === null ? undefined : data.branches.find(branch => branch.id === selected.branchId);

  return <>
    <RecurringTabs tab={tab} />
    <FilterBar canClear={filters.type !== "" || filters.branch !== "" || filters.place !== "" || filters.template !== ""} onClear={() => setFilters(NO_FILTERS)}>
      <SelectField label="Work Order Type" value={filters.type} options={types.map(type => ({ value: type, label: type }))}
        onChange={type => setFilters({ ...filters, type })} disabled={types.length === 0} />
      <SelectField label="Branch" value={filters.branch} options={data.branches.map(branch => ({ value: branch.id, label: branch.name }))}
        onChange={branch => setFilters({ ...filters, branch })} />
      <SelectField label="Template" value={filters.template} options={[...templates].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))}
        onChange={value => setFilters({ ...filters, template: value })} disabled={templates.size === 0} />
      <TextField label="City / ZIP" value={filters.place} onChange={place => setFilters({ ...filters, place })} />
    </FilterBar>
    {tab === "list" ? <SeriesList series={series} total={data.series.length} branches={data.branches} types={allTypes} today={data.today} onClear={() => setFilters(NO_FILTERS)} />
      : data.series.length === 0 ? <Panel label="Due, Not Booked, by Branch and Week"><NoSeries /></Panel> : <div className={styles.layout}>
      <div className={styles.main}>
        <Panel className={styles.gridPanel} label="Due, Not Booked, by Branch and Week">
          <div className={styles.panelHead}>
            <h2>Due, Not Booked, by Branch and Week</h2>
            <span>Next {data.weeks.length} weeks</span>
          </div>
          <ul className={styles.legend} aria-label="Legend">
            <li><span className={styles.swatchEnough} aria-hidden />Enough Free Time</li>
            <li><span className={styles.swatchShort} aria-hidden />Short on Time</li>
            <li><span className={styles.swatchSelected} aria-hidden />Selected</li>
          </ul>
          <table className={styles.grid}>
            <thead><tr><th><span className="sr-only">Branch</span></th>{data.weeks.map(week => <th key={week} scope="col">{weekLabel(week)}</th>)}</tr></thead>
            <tbody>{branches.map(branch => <tr key={branch.id}>
              <th scope="row">{branch.name}<small>{branch.metroName}</small></th>
              {data.weeks.map(week => {
                const cell = demandCell(series, data.days, branch.id, week, data.today);
                const isSelected = selected?.branchId === branch.id && selected.week === week;
                const short = cell.shortMin > 0;
                return <td key={week}>
                  <button type="button" className={`${styles.cell} ${short ? styles.cellShort : ""} ${isSelected ? styles.cellSelected : ""}`}
                    data-demand-cell={`${branch.id}|${week}`} aria-pressed={isSelected}
                    aria-label={`${branch.name}, ${weekLabel(week)}: ${cell.notBooked} not booked`}
                    onClick={() => setSelected(isSelected ? null : { branchId: branch.id, week })}>
                    <span className={styles.cellCount}><strong>{cell.notBooked}</strong> Not Booked</span>
                    <span className={styles.cellLine}>{cell.booked} booked · {cell.reserved} reserved · {hoursLabel(cell.freeMin)} free</span>
                    {short && <span className={styles.cellShortLine}>Short {hoursLabel(cell.shortMin, "up")}</span>}
                    {cell.untimed > 0 && <span className={styles.cellShortLine}>{cell.untimed} without usable minutes</span>}
                  </button>
                </td>;
              })}
            </tr>)}</tbody>
          </table>
          <p className={styles.note}>
            Free time is each technician&apos;s shift from today on, less booked visits, approved time off and reserved times. Drive time is not
            counted, so the scheduler may fit less. Overdue customers are counted in the first week.
            {unbranched > 0 && ` ${unbranched} customer${unbranched === 1 ? " has" : "s have"} no branch: no WaterFlex coordinates, or outside every service area.`}
            {beyond > 0 && ` ${beyond} more ${beyond === 1 ? "is" : "are"} due after these weeks.`}
          </p>
        </Panel>
        {selected !== null && selectedBranch !== undefined && <WeekSchedule branchName={selectedBranch.name}
          days={data.days.filter(item => item.branchId === selected.branchId && weekdays(selected.week).includes(item.date))} week={selected.week}
          today={data.today} />}
      </div>
      {selected !== null && selectedBranch !== undefined && <ReservePanel key={`${selected.branchId}|${selected.week}`} branch={selectedBranch}
        week={selected.week} today={data.today} types={allTypes} filtered={series.length < data.series.length} onDone={() => router.refresh()}
        series={series.filter(item => item.branchId === selected.branchId && item.week === selected.week)}
        days={data.days.filter(item => item.branchId === selected.branchId && weekdays(selected.week).includes(item.date))} />}
    </div>}
  </>;
}

/** The selected branch week: each weekday's working technicians, booked visits solid and reservations dashed. */
function WeekSchedule({ branchName, week, days, today }: { branchName: string; week: string; days: readonly DemandDay[]; today: string }) {
  return <Panel className={styles.weekPanel} label="On the Schedule">
    <div className={styles.panelHead}><h2>On the Schedule · {branchName}, {weekLabel(week)}</h2></div>
    <ul className={styles.legend} aria-label="Week legend">
      <li><span className={styles.swatchBooked} aria-hidden />Booked</li>
      <li><span className={styles.swatchReserved} aria-hidden />Reserved, Not Sent to the Scheduler</li>
    </ul>
    <div className={styles.week}>
      {weekdays(week).map(date => {
        const working = days.filter(item => item.date === date && item.shift !== null);
        return <section key={date} className={styles.weekDay} aria-label={dayLabel(date)} data-week-day={date}>
          <h3>{dayLabel(date)}</h3>
          {working.length === 0 && <p className={styles.muted}>No technician working</p>}
          {working.map(item => <div key={item.technicianId} className={styles.techDay}>
            <p className={styles.muted}>{item.technicianName}{date < today ? "" : ` · ${hoursLabel(item.freeMin)} free`}</p>
            {[...item.visits.map(visit => ({ key: visit.id, startMin: visit.startMin, label: visit.customerName, reserved: false })),
              ...item.reservations.filter(reservation => !reservation.placed).map(reservation =>
                ({ key: reservation.id, startMin: reservation.startMin, label: reservation.customerName, reserved: true }))]
              .sort((a, b) => a.startMin - b.startMin).map(entry => <p key={entry.key} className={entry.reserved ? styles.reservedBlock : styles.bookedBlock}
                data-reserved={entry.reserved ? entry.key : undefined}>
                {clockLabel(entry.startMin)} · {entry.label}
              </p>)}
          </div>)}
        </section>;
      })}
    </div>
  </Panel>;
}

/**
 * Reserving times for the open customers of a branch week: who is due and where each stands, the technician-days with
 * free time by day, those already in the area chosen first, and the one action, which stays in view while the rest scrolls.
 */
function ReservePanel({ branch, week, today, series, days, types, filtered, onDone }: {
  branch: DemandData["branches"][number]; week: string; today: string; series: readonly DemandSeries[]; days: readonly DemandDay[]; types: readonly string[];
  /** Whether the filters hide some customers, so that nobody due may only mean nobody shown. */
  filtered: boolean; onDone: () => void;
}) {
  const open = series.flatMap(item => item.reservation === null && !isBooked(item) && item.durationMin !== null ? [{ ...item, durationMin: item.durationMin }] : []);
  const located = open.flatMap(item => item.location === null ? [] : [item.location]);
  const usable = days.filter(item => item.date >= today && item.freeMin > 0);
  const near = usable.filter(item => inArea(item.visits.flatMap(visit => visit.location === null ? [] : [visit.location]), located));
  const others = usable.filter(item => !near.includes(item));
  const key = (item: DemandDay) => `${item.technicianId}|${item.date}`;
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set((near.length > 0 ? near : others).map(key)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  // The days stay as chosen while the page follows changes; a reservation being sent holds the reload until it is done.
  useLiveHold(busy);
  // Times are given out in this order, so a technician already in the area is filled first whatever the day.
  const chosenDays = [...near, ...others].filter(item => chosen.has(key(item)));
  const freeMin = chosenDays.reduce((sum, item) => sum + item.freeMin, 0);
  const openMin = open.reduce((sum, item) => sum + item.durationMin, 0);

  function choose(items: readonly DemandDay[], on: boolean) {
    const next = new Set(chosen);
    for (const item of items) if (on) next.add(key(item)); else next.delete(key(item));
    setChosen(next);
  }

  async function reserve() {
    setBusy(true); setError(null); setOutcome(null);
    try {
      const response = await fetch("/api/recurring/reservations", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branchId: branch.id, week, days: chosenDays.map(item => ({ technicianId: item.technicianId, date: item.date })),
          seriesIds: open.map(item => item.id) }) });
      const result = await readResponse(response, reservationResult);
      const names = result.unplaced.map(id => open.find(item => item.id === id)).flatMap(item => item === undefined ? [] : [customerOf(item)]);
      setOutcome((result.reserved.length === 0 ? "No times were reserved." : `Reserved ${result.reserved.length} time${result.reserved.length === 1 ? "" : "s"}.`)
        + (names.length > 0 ? ` ${names.length} did not fit in one free stretch on the chosen days: ${names.join(", ")}.` : ""));
      onDone();
    } catch (failure) { setError(errorMessage(failure, "The times could not be reserved. Try again.")); }
    finally { setBusy(false); }
  }

  const customers = (label: string, items: readonly DemandSeries[]) => items.length > 0 && <section key={label}>
    <h4>{label}<span>{items.length}</span></h4>
    <ul className={styles.customerList} aria-label={label}>{items.map(item => { const due = dueText(item.dueDate, today); return <li key={item.id} data-series={item.id}>
      <p className={styles.customerLine}><Link href={customerHref(item.accountNumber, "work-orders")}>{customerOf(item)}</Link><SeriesStatus series={item} /></p>
      <p className={styles.serviceLine}><SeriesType series={item} types={types} />{item.codes.map(code => code.name).join(", ")}</p>
      <p className={styles.muted}>
        {item.place} · due {shortDate(item.dueDate)}, <span data-problem={due.late || undefined}>{due.text}</span>
        {item.durationMin === null ? " · no usable minutes" : ` · ${item.durationMin}\u00a0min`}{item.prefers !== null && ` · prefers ${item.prefers}`}
      </p>
      <ReservationActions series={item} metroId={branch.metroId} onDone={onDone} />
    </li>; })}</ul>
  </section>;
  const booked = series.filter(isBooked), reserved = series.filter(item => !isBooked(item) && item.reservation !== null), waiting = series.filter(item => !isBooked(item) && item.reservation === null);
  const count = (number: number) => `${number} ${number === 1 ? "Customer" : "Customers"}`;
  const check = (items: readonly DemandDay[]) => { const on = items.filter(item => chosen.has(key(item))).length;
    return <input type="checkbox" checked={on === items.length} ref={element => { if (element !== null) element.indeterminate = on > 0 && on < items.length; }} onChange={event => choose(items, event.target.checked)} />; };

  return <aside className={styles.reservePanel} aria-label="Reserve Times">
    <div className={styles.reserveHead}>
      <h2>{series.length === 0 ? "Nobody Is Due This Week" : open.length === 0 ? "No Customers Left to Reserve" : `Reserve Times for ${count(open.length)}`}</h2>
      <p>{branch.name}, {weekLabel(week)}</p>
    </div>
    <div className={styles.reserveBody} tabIndex={0} role="group" aria-label="Customers and days">
      {series.length === 0 ? <p>{filtered ? "No customer that matches the filters is due at this branch this week." : "No customer is due at this branch this week."}</p>
        : <><h3>Customers Due</h3>{customers("To Reserve", waiting)}{customers("Reserved", reserved)}{customers("Booked", booked)}</>}
      {open.length > 0 && <>
        <h3>When</h3>
        {usable.length === 0 ? <p className={styles.muted}>No technician has free time left this week.</p> : <>
          <p className={styles.muted}>{near.length === 0 ? "No technician has a visit near these customers this week." : <><MapPin size={12} aria-hidden /> marks a technician who already has a visit near these customers that day.</>}</p>
          {[...new Set(usable.map(item => item.date))].sort().map(date => { const items = usable.filter(item => item.date === date), on = items.filter(item => chosen.has(key(item))).length;
            return <fieldset key={date} className={styles.dayGroup} data-day={date}>
              <legend className="sr-only">{dayLabel(date)}</legend>
              <label className={styles.dayHead}>{check(items)}<strong>{dayLabel(date)}</strong><span>{on} of {items.length} chosen</span></label>
              {items.map(item => <label key={key(item)}>{check([item])}<span className={styles.techName}>{item.technicianName}</span>{near.includes(item) && <MapPin size={12} role="img" aria-label="in the area" />}
                <span>{hoursLabel(item.freeMin)} free, longest {longestLabel(item)}</span></label>)}
            </fieldset>; })}
        </>}
        <p className={styles.muted}>
          Each customer, earliest due first, gets the first free time on the chosen days that its visit fits, near the area first. A visit needs one free stretch as
          long as its time. Reserved times are not sent to the scheduler yet: book each one to place its work order on the calendar.
        </p>
      </>}
    </div>
    {(open.length > 0 || outcome !== null) && <div className={styles.reserveFoot}>
      {outcome !== null && <p className={styles.outcome} role="status">{outcome}</p>}
      {error !== null && <p className={styles.error} role="alert">{error}</p>}
      {open.length > 0 && <>
        <p className={freeMin >= openMin ? styles.enough : styles.shortText}>{hoursLabel(freeMin)} free on the chosen days for {hoursLabel(openMin, "up")} due.{freeMin < openMin && ` Short ${hoursLabel(openMin - freeMin, "up")}.`}</p>
        <Button onClick={() => void reserve()} disabled={busy || chosenDays.length === 0}>{busy ? "Reserving..." : `Reserve ${open.length} ${open.length === 1 ? "Time" : "Times"}`}</Button>
      </>}
    </div>}
  </aside>;
}
