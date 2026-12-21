"use client";

import { useEffect, useMemo, useState } from "react";
import { ListFilter } from "lucide-react";
import { scheduleDayCookie, scheduleViewCookie } from "@/lib/scheduleMemoryCore";
import { cardMatches, hasFilters, NO_FILTERS, waitingMatches, type CardFilters, type WorkOrdersDay } from "@/lib/workOrdersDayCore";
import { Chip, EmptyState, FilterBar, Panel, STATUS_LABEL, type WorkOrderStatus } from "@/app/portal/ui";
import { SelectField, SwatchSelectField, TextField } from "@/app/portal/ui/fields";
import type { CalendarData } from "./loadCalendar";
import DayStepper, { dayHeading } from "./DayStepper";
import RoutesMap from "./RoutesMap";
import ScheduleView from "./ScheduleView";
import type { ScheduleViewName } from "./scheduleHref";
import type { ScheduleVersionStamp } from "./useScheduleVersion";
import styles from "./schedule.module.css";

export type { ScheduleViewName };

const STATUSES: readonly WorkOrderStatus[] = ["SCHEDULED", "COMPLETED"];
const NOT_YET = "Not available yet: the portal does not keep this for work orders.";

export interface CalendarProps extends CalendarData {
  metroId: string;
  timezone: string;
  date: string;
  placeJobId: string | null;
  /** Open the new work order form on arrival (`?new=1`). */
  startNew: boolean;
}

/**
 * The schedule's filters, its head (the day and the technician picker, on one row for every view) and the chosen view.
 * Filters and the picker apply on the page: the calendar hides what they leave out but still works out places from
 * every visit.
 */
export default function ScheduleWorkspace({ view, calendar, day, mapVersion, metroId, timezone, date }: {
  view: ScheduleViewName;
  /** The calendar's week, for the Calendar and Dual views. */
  calendar: CalendarProps | null;
  /** The metro day's routes, for the Map and Dual views. */
  day: WorkOrdersDay | null;
  /** The week's version for Map View, which has no calendar to notice changes; null in the views with a calendar. */
  mapVersion: ScheduleVersionStamp | null;
  metroId: string;
  timezone: string;
  /** The day on screen. */
  date: string;
}) {
  // The view and day on screen are remembered for this session, so the schedule reopens on them after the user leaves.
  useEffect(() => { document.cookie = scheduleViewCookie(view); }, [view]);
  useEffect(() => { document.cookie = scheduleDayCookie(date); }, [date]);
  const [filters, setFilters] = useState<CardFilters>(NO_FILTERS);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const set = (change: Partial<CardFilters>) => setFilters(current => ({ ...current, ...change }));
  const filtered = hasFilters(filters);

  const technicians = calendar?.technicians ?? day?.technicians ?? [];
  const shownTechnicians = technicians.filter(tech => !hidden.has(tech.id));
  const hiddenTechnicians = technicians.filter(tech => hidden.has(tech.id));
  // The filters offer what is on screen: the calendar week's work orders, or the map day's.
  const onScreen = calendar !== null ? [...calendar.appointments, ...calendar.jobs] : [...(day?.cards ?? []), ...(day?.waiting ?? [])];
  const typeOptions = [...new Set(onScreen.flatMap(item => item.workOrder.workOrderType ?? []))].sort((a, b) => a.localeCompare(b))
    .map(type => ({ value: type, label: type }));
  const reasonNames = new Map(onScreen.flatMap(item => item.workOrder.reasonCodes.map(code => [code.code, code.name] as const)));
  // A calendar card is colored by its first reason code, the job's service, so the filter shows each code's color in
  // place of a legend. Only the calendar is colored this way; a code that colors nothing on screen has no swatch.
  const reasonSwatches = new Map(calendar === null ? [] : [...calendar.appointments, ...calendar.jobs].map(item => [item.serviceCode, item.serviceColor.color] as const));
  const reasonOptions = [...reasonNames.entries()].sort(([, a], [, b]) => a.localeCompare(b))
    .map(([code, name]) => ({ value: code, label: name, swatch: reasonSwatches.get(code) ?? null }));

  const mapTechnicians = useMemo(() => (day?.technicians ?? []).filter(tech => !hidden.has(tech.id)), [day, hidden]);
  const cards = useMemo(() => (day?.cards ?? []).filter(card => cardMatches(card, filters)), [day, filters]);
  const waiting = useMemo(() => (day?.waiting ?? []).filter(order => waitingMatches(order, filters)), [day, filters]);

  const picker = (
    <fieldset className={styles.picker}>
      <legend>{view === "map" ? "Show Routes For" : "Display Calendar For"}</legend>
      {shownTechnicians.map(tech => <Chip key={tech.id} onRemove={() => setHidden(current => new Set([...current, tech.id]))} removeLabel={`Hide ${tech.name}`}>
        <span className={styles.chipDot} style={{ background: tech.color }} />{tech.name}
      </Chip>)}
      {hiddenTechnicians.length > 0 && <select className={styles.pickerMore} value="" aria-label="Show a hidden technician"
        title={`${hiddenTechnicians.length} hidden`}
        onChange={event => { const id = event.target.value; setHidden(current => new Set([...current].filter(item => item !== id))); }}>
        <option value="">+{hiddenTechnicians.length}</option>
        {hiddenTechnicians.map(tech => <option key={tech.id} value={tech.id}>{tech.name}</option>)}
      </select>}
      {technicians.length === 0 && <span className={styles.pickerNone}>No technicians work in this metro this week</span>}
    </fieldset>
  );

  const calendarView = calendar === null ? null : <ScheduleView metroId={calendar.metroId}
    monday={calendar.monday} date={calendar.date} timezone={calendar.timezone}
    technicians={calendar.technicians} appointments={calendar.appointments} absences={calendar.absences} jobs={calendar.jobs}
    services={calendar.services} placeJobId={calendar.placeJobId} startNew={calendar.startNew} accountsAvailable={calendar.accountsAvailable} version={calendar.version}
    filters={filters} hiddenTechnicianIds={hidden} compact={view === "dual"} />;
  const nothingMatches = filtered && cards.length === 0 && waiting.length === 0 && day !== null && (day.cards.length > 0 || day.waiting.length > 0);
  const mapView = day === null ? null : nothingMatches
    ? <EmptyState icon={ListFilter} title="No work orders match these filters"
      actions={<button type="button" className={styles.outlinedButton} onClick={() => setFilters(NO_FILTERS)}>Clear Filters</button>}>
      Try removing a filter, or check another day.
    </EmptyState>
    : <RoutesMap day={day} technicians={mapTechnicians} cards={cards} waiting={waiting} view={view === "dual" ? "dual" : "map"}
      follow={view === "map" ? mapVersion : null} />;

  return <>
    <FilterBar canClear={filtered} onClear={() => setFilters(NO_FILTERS)} className={styles.filters}>
      <SelectField label="Work Order Type" value={filters.type} onChange={type => set({ type })} options={typeOptions}
        disabled={typeOptions.length === 0 && filters.type === ""} hint={typeOptions.length === 0 ? "No work order on screen has a type." : undefined} />
      <SelectField label="Status" value={filters.status} onChange={status => set({ status })}
        options={STATUSES.map(status => ({ value: status, label: STATUS_LABEL[status] }))} />
      <SwatchSelectField label="Reason Code" value={filters.reason} onChange={reason => set({ reason })} options={reasonOptions} />
      <SelectField label="Branch" value="" options={[]} disabled hint={NOT_YET} />
      <TextField label="City / ZIP" value={filters.place} onChange={place => set({ place })} />
    </FilterBar>

    <Panel className={styles.board} label="Schedule">
      <div className={styles.boardHead}>
        <DayStepper metroId={metroId} view={view} date={date} timezone={timezone} />
        {picker}
      </div>

      <div className={styles.view}>
        {view === "map" ? mapView
          : view === "dual" ? <div className={styles.dual}><div className={styles.dualCalendar}>{calendarView}</div>{mapView}</div>
          : calendarView}
      </div>

      {view === "map" && day !== null && day.cards.length === 0 && day.waiting.length === 0 &&
        <p className={styles.quiet} role="status">No work orders on {dayHeading(day.date)} in {day.metro.name}.</p>}
    </Panel>
  </>;
}
