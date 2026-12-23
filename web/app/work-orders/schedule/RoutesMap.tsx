"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronUp, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import MapLegend from "@/app/dispatch/MapLegend";
import type { BoardAppointment, BoardTechnician } from "@/app/dispatch/types";
import { serviceColor } from "@/lib/categoryColors";
import { leadCategory } from "@/lib/reasonCodeCategories";
import { shownMinutes } from "@/lib/reasonCodesCore";
import {
  workOrderLabel,
  clockLabel, durationLabel, routeOf, type WaitingWorkOrder, type WorkOrderCard, type WorkOrderTechnician, type WorkOrdersDay,
} from "@/lib/workOrdersDayCore";
import { StatusIcon } from "@/app/portal/ui";
import AvatarPhoto from "@/app/components/AvatarPhoto";
import { TechnicianAvatar } from "./CalendarParts";
import styles from "./schedule.module.css";
import { usePanelFold } from "./usePanelFold";
import { useScheduleVersion, type ScheduleVersionStamp } from "./useScheduleVersion";

// The dispatch board's map, reused as it is: it fetches the day's road routes and draws every technician's route.
const DispatchMap = dynamic(() => import("@/app/dispatch/DispatchMap"), { ssr: false,
  loading: () => <div className={styles.mapLoading}>Loading road routes...</div> });

function boardTechnician(tech: WorkOrderTechnician): BoardTechnician {
  const shift = tech.shift ?? tech.usualShift;
  return { id: tech.id, name: tech.name, color: tech.color, photoUrl: tech.photoUrl, homeLat: tech.homeLat, homeLng: tech.homeLng, shiftStartMin: shift.startMin, shiftEndMin: shift.endMin };
}

function boardAppointment(card: WorkOrderCard): BoardAppointment {
  return { id: card.appointmentId, technicianId: card.technicianId, sequence: card.sequence, windowStart: card.windowStart, windowEnd: card.windowEnd,
    plannedStart: card.plannedStart, plannedEnd: card.plannedEnd, customerName: card.customerName, serviceName: workOrderLabel(card.workOrder), category: leadCategory(card.workOrder.reasonCodes),
    addressLine: `${card.street}, ${card.place}`, lat: card.lat, lng: card.lng, allottedMin: shownMinutes(card.workOrder),
    geocodePrecision: card.geocodePrecision, pinConfirmedAt: card.pinConfirmedAt, jobStatus: card.jobStatus };
}

/** A stop's time stands on its category's color, as its card does on the calendar. */
function timeStyle(stop: WorkOrderCard): CSSProperties & Record<"--svc", string> {
  const { color, text } = serviceColor(leadCategory(stop.workOrder.reasonCodes));
  return { "--svc": color, color: text };
}

function RouteCard({ tech, cards, open, onToggle }: {
  tech: WorkOrderTechnician; cards: readonly WorkOrderCard[]; open: boolean; onToggle: () => void;
}) {
  const route = routeOf(tech.id, cards);
  const span = route.startMin !== null && route.endMin !== null ? ` · ${clockLabel(route.startMin)} to ${clockLabel(route.endMin)} · ${durationLabel(route.endMin - route.startMin)}` : "";
  return (
    <section className={styles.routeCard} aria-label={`${tech.name}'s route`}>
      <button type="button" className={styles.routeHead} onClick={onToggle} aria-expanded={open}>
        <TechnicianAvatar technician={tech} />
        <span><strong>{tech.name}</strong><small>{route.stops.length} {route.stops.length === 1 ? "stop" : "stops"}{span}{tech.shift === null ? " · off" : ""}</small></span>
        {open ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
      </button>
      {open && <ol className={styles.stops}>
        {route.stops.map((stop, index) => <li key={stop.appointmentId}>
          <span className={styles.stopNumber} style={{ background: tech.color }}>{index + 1}</span>
          <span className={styles.stopBody}>
            <span><mark style={timeStyle(stop)}>{clockLabel(stop.startMin)}</mark> {stop.place}</span>
            <small>{workOrderLabel(stop.workOrder)}</small>
          </span>
          {stop.status && <StatusIcon status={stop.status} />}
        </li>)}
        {route.stops.length === 0 && <li className={styles.quiet}>No stops this day</li>}
      </ol>}
    </section>
  );
}

function UnassignedList({ waiting, metroId, date }: { waiting: readonly WaitingWorkOrder[]; metroId: string; date: string }) {
  return (
    <section className={styles.routeCard} aria-label="Unassigned work orders">
      <div className={styles.routeHead}>
        <span><strong>Unassigned · {waiting.length}</strong><small>Assign opens the day calendar to place one</small></span>
      </div>
      <ol className={styles.stops}>
        {waiting.map(order => <li key={order.jobId}>
          <span className={styles.stopUnassigned} aria-hidden>?</span>
          <span className={styles.stopBody}><span>{order.place}</span><small>{workOrderLabel(order.workOrder)} · {durationLabel(shownMinutes(order.workOrder))}</small></span>
          <Link className={styles.assign} href={`/work-orders/schedule?${new URLSearchParams({ metroId, date, placeJob: order.jobId }).toString()}`}
            title="Opens the day calendar with this work order being placed">Assign</Link>
        </li>)}
        {waiting.length === 0 && <li className={styles.quiet}>Nothing waiting</li>}
      </ol>
    </section>
  );
}

/**
 * Reloads the page when another dispatcher, a booking or the overnight run changes the week, so Map View, which has
 * no calendar to notice it, shows the new routes. Dual View's calendar runs its own check.
 */
function FollowSchedule({ metroId, stamp }: { metroId: string; stamp: ScheduleVersionStamp }) {
  const router = useRouter();
  useScheduleVersion(metroId, stamp.monday, stamp.version, () => router.refresh());
  return null;
}

/**
 * What the drawn routes depend on: every visit's technician, place in the order, times and pin, and every
 * technician's home and shift. The road routes are fetched again when it changes, and only then: a filter or a change
 * on another day of the week leaves it as it was.
 */
function routesVersion(day: WorkOrdersDay): string {
  const visits = day.cards.map(card =>
    `${card.appointmentId}@${card.technicianId}@${card.sequence}@${card.plannedStart}@${card.plannedEnd}@${card.lat}@${card.lng}`).sort();
  const technicians = day.technicians.map(tech =>
    `${tech.id}@${tech.homeLat}@${tech.homeLng}@${tech.shift === null ? "off" : `${tech.shift.startMin}-${tech.shift.endMin}`}`).sort();
  return [...visits, ...technicians].join(",");
}

/**
 * The design's map view: a routes panel that folds to technician avatars, beside the day's road routes. Every route is
 * drawn; choosing an avatar brings one technician forward and fades the others. Dual View shows the map alone, since
 * the day calendar beside it already lists each technician's visits and the unassigned work orders.
 */
export default function RoutesMap({ day, technicians, cards, waiting, view, follow }: {
  day: WorkOrdersDay; technicians: readonly WorkOrderTechnician[]; cards: readonly WorkOrderCard[]; waiting: readonly WaitingWorkOrder[];
  /** The view the map is in: Map has the routes panel, open until the user folds it; Dual has no panel. */
  view: "map" | "dual";
  /** The week's version the page was rendered with, for Map View to notice changes itself; null when a calendar beside it does. */
  follow: ScheduleVersionStamp | null;
}) {
  const sidebar = view === "map";
  const [expanded, setExpanded] = usePanelFold("routes", view, sidebar);
  const [focus, setFocus] = useState<string | null>(null);
  const [openRoutes, setOpenRoutes] = useState<ReadonlySet<string>>(() => new Set(technicians.slice(0, 1).map(tech => tech.id)));
  // The map is given every technician and visit of the day, so each drawn route has its technician; filters shape the panel.
  const mapTechnicians = useMemo(() => day.technicians.map(boardTechnician), [day.technicians]);
  const mapAppointments = useMemo(() => day.cards.map(boardAppointment), [day.cards]);
  const revision = useMemo(() => routesVersion(day), [day]);
  const stopCount = cards.filter(card => technicians.some(tech => tech.id === card.technicianId)).length;

  return (
    <div className={`${styles.mapLayout} ${!sidebar ? styles.mapLayoutBare : expanded ? styles.mapLayoutOpen : ""}`} data-work-orders-map>
      {follow !== null && <FollowSchedule metroId={day.metro.id} stamp={follow} />}
      {!sidebar ? null : expanded ? <aside className={styles.routesPanel} aria-label="Routes">
        <div className={styles.routesTitle}>
          <h3>Routes <small>{technicians.length} {technicians.length === 1 ? "technician" : "technicians"} · {stopCount} stops</small></h3>
          <button type="button" className={styles.iconButton} onClick={() => setExpanded(false)} aria-label="Collapse routes"><PanelLeftClose size={14} aria-hidden /></button>
        </div>
        {technicians.map(tech => <RouteCard key={tech.id} tech={tech} cards={cards} open={openRoutes.has(tech.id)}
          onToggle={() => setOpenRoutes(current => { const next = new Set(current); if (!next.delete(tech.id)) next.add(tech.id); return next; })} />)}
        <UnassignedList waiting={waiting} metroId={day.metro.id} date={day.date} />
      </aside>
      : <aside className={styles.avatarRail} aria-label="Technicians">
        <button type="button" className={styles.iconButton} onClick={() => setExpanded(true)} aria-label="Expand routes"><PanelLeftOpen size={14} aria-hidden /></button>
        {technicians.map(tech => <button key={tech.id} type="button" className={styles.avatar}
          style={{ background: tech.color, ...(tech.photoUrl === null ? {} : { borderColor: tech.color }) }} aria-label={`Bring ${tech.name}'s route forward`}
          aria-pressed={focus === tech.id} title={`Bring ${tech.name}'s route forward`} onClick={() => setFocus(current => current === tech.id ? null : tech.id)}>
          <AvatarPhoto src={tech.photoUrl} fallback={tech.initials} />
        </button>)}
        <span className={styles.avatarUnassigned} title={`${waiting.length} unassigned`} aria-label={`${waiting.length} unassigned`}>?<b>{waiting.length}</b></span>
      </aside>}
      <div className={styles.mapArea}>
        <DispatchMap technicians={mapTechnicians} appointments={mapAppointments} timezone={day.metro.timezone} metroId={day.metro.id} date={day.date}
          revision={revision} focusTechnicianId={focus} overlay={<MapLegend currentRoute={false} homes depot changed={false} />} />
      </div>
    </div>
  );
}
