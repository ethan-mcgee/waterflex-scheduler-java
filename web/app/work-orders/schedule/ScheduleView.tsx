"use client";

import Link from "next/link";
import { errorMessage } from "@/lib/contracts";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { MapPin, TriangleAlert, Utensils } from "lucide-react";
import { useAbortOnUnmount } from "@/app/portal/useAbortOnUnmount";
import { formatTimeRange, todayInTz } from "@/lib/date";
import { CARD_INSET_PX, cardLayout, dayFillsSpace, DEFAULT_HOUR_PX, fittedHourPx, minCardPx } from "@/lib/calendarFitCore";
import { msToNextMinute, nowMinute } from "@/lib/nowLineCore";
import { hourMarks } from "@/lib/timeAxisCore";
import styles from "./calendar.module.css";
import AvatarPhoto from "@/app/components/AvatarPhoto";
import type { MoveCheckResult } from "@/lib/contracts";
import { moveCheckStart, recordMoveCheck, requestMoveCheck } from "@/lib/moveCheck";
import { useAppointmentDrag, type DropCell, type Grip } from "./useAppointmentDrag";
import { usePlacement, type PlacementSubject } from "./usePlacement";
import { useScheduleVersion } from "./useScheduleVersion";
import { useJobOffers, type JobOffer } from "./useJobOffers";
import { useSaveNotice } from "./useSaveNotice";
import SaveToast from "./SaveToast";
import PlacementPanel, { addedDriveText, currentVerdict } from "./PlacementPanel";
import { bestOptions, findGap, placeKey, placeNamed, previewTimes, recommendation, relativeToBest, saveGate, spotAt, spotKey, verdict, type Fit, type Spot } from "@/lib/placementRules";
import { enterConfirms, focusKind, undoPressed } from "@/lib/scheduleKeysCore";
import type { InsertionGap } from "@/lib/insertionContract";
import { attachedDrive, driveLabel, lunchSplit, previewDrives, type LunchSplit, type VisitDrive } from "@/lib/scheduleDrive";
import { laneLayout, type LaneItem, type LanePlace } from "@/lib/scheduleLanes";
import type { ServiceColor } from "@/lib/serviceColors";
import { UNHELD_REASON_TEXT, type LunchOrder, type UnheldReason } from "@/lib/lunchBreak";
import { useScheduleDrive, type DriveState } from "./useScheduleDrive";
import type { PlacementPreview, PlacementSaved } from "@/lib/contracts";
import type { ScheduleAbsence, ScheduleAppointment, ScheduleJob, ScheduleService, ScheduleTechnician } from "./types";
import { cardAccountLine, hasFilters, initials, itemMatches, workOrderLabel, type CardFilters } from "@/lib/workOrdersDayCore";
import WorkOrderPanel from "./WorkOrderPanel";
import EditWorkOrderDialog from "./EditWorkOrderDialog";
import NewWorkOrderDialog, { type SavedWorkOrder } from "./NewWorkOrderDialog";
import { useNewWorkOrderOpener } from "./NewWorkOrderLauncher";
import { scheduleHref } from "./scheduleHref";

function localDate(dateKey: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year || 1970, (month || 1) - 1, day || 1);
}

function formatTime(value: string, timezone: string): string {
  return new Date(value).toLocaleTimeString(undefined, {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatMinuteOfDay(value: number): string {
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  const period = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return minute === 0 ? `${displayHour} ${period}` : `${displayHour}:${String(minute).padStart(2, "0")} ${period}`;
}

function minuteOfDay(value: string, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

function scheduleDay(technician: ScheduleTechnician, dateKey: string) {
  const day = technician.days[dateKey];
  if (!day) throw new Error(`Missing technician availability for ${dateKey}`);
  if (day.available && (day.shiftStartMin == null || day.shiftEndMin == null || day.shiftStartMin >= day.shiftEndMin))
    throw new Error(`Invalid technician availability for ${dateKey}`);
  return day;
}

function formatWindow(appointment: ScheduleAppointment, timezone: string): string {
  return `${formatTime(appointment.windowStart, timezone)} - ${formatTime(
    appointment.windowEnd,
    timezone
  )}`;
}

/** A drive band of a visit's block: its height on the timeline and what it says. */
interface DriveBand { px: number; minutes: number; label: string }

/** How a visit card stands out while something is being placed. */
type CardEmphasis = "selected" | "dimmed" | "trace";
const EMPHASIS_CLASS: Record<CardEmphasis, string | undefined> = {
  selected: styles.selectedCard, dimmed: styles.dimmedCard, trace: styles.traceCard,
};
type CardStand = "returns" | "held";
const STAND_CLASS: Record<CardStand, string | undefined> = { returns: styles.returnCard, held: styles.heldCard };

/** The share of the column a shape takes in its lane: its left edge and width inside the cell's side margins. */
function laneStyle(lane: LanePlace | undefined): CSSProperties {
  if (lane === undefined || lane.lanes < 2) return {};
  return { left: `calc(0.35rem + (100% - 0.7rem) * ${lane.lane} / ${lane.lanes})`, right: "auto",
    width: `calc((100% - 0.7rem) / ${lane.lanes} - 2px)` };
}

/** The lane as data attributes, for tests and styles; nothing when the shape has the column to itself. */
function laneData(lane: LanePlace | undefined): Record<string, number> {
  return lane === undefined || lane.lanes < 2 ? {} : { "data-lane": lane.lane, "data-lanes": lane.lanes };
}

function AppointmentCard({
  appointment,
  timezone,
  onSelect,
  timelineStyle,
  bodyPx,
  drag,
  drive,
  emphasis,
  ifSaved,
  caption,
  lane,
  stand,
}: {
  appointment: ScheduleAppointment;
  timezone: string;
  onSelect: (appointment: ScheduleAppointment) => void;
  timelineStyle?: CSSProperties;
  /**
   * On the timeline: how tall the visit itself is drawn, which decides the lines the card has room for. Absent in the
   * agenda list, where a card is as tall as its lines.
   */
  bodyPx?: number;
  /** Present on the timelines, where a card can be dragged to another place. */
  drag?: { press: (appointment: ScheduleAppointment, event: ReactPointerEvent) => void; clickSuppressed: () => boolean };
  /**
   * On the day view once drive times are in: the drive drawn before (first visit of a stretch) and after the visit. A
   * leg the lunch separates from the visit is null here and drawn on its own at the lunch's edge.
   */
  drive?: { before: DriveBand | null; after: DriveBand | null };
  /**
   * While something is being placed: the visit being moved is `selected`, at full strength where it is booked, picked
   * place or not, and every other visit is `dimmed`; the one in the user's hand while dragging is a `trace`.
   */
  emphasis?: CardEmphasis;
  /** The start the picked place would give this visit, as the card says it; the card stays at its booked time. */
  ifSaved?: string;
  /** What the visit being moved says on its own card, in place of its last line: that its places are loading. */
  caption?: string;
  /** The lane the card shares with an overlapping place, when it shares one. */
  lane?: LanePlace;
  /**
   * While a visit is moved to a picked place: its old slot `returns` it there when clicked, and every other visit is
   * `held`, so no other can be picked up until the move is put back, saved or cancelled.
   */
  stand?: CardStand;
}) {
  const colors = appointment.serviceColor;
  const layout = cardLayout(bodyPx ?? null, lane?.lanes ?? 1);
  const label = workOrderLabel(appointment.workOrder);
  const time = formatTimeRange(appointment.plannedStart, appointment.plannedEnd, timezone);
  // The customer request is the card's description; a work order without one draws no description line.
  const request = appointment.workOrder.customerRequest;
  const description = layout.kind === "stacked" && layout.descriptionLines > 0 && request !== null && request.trim() !== ""
    ? { text: request, lines: layout.descriptionLines } : null;
  // The band shows the minutes; where the drive goes is in its title, so the day stays quiet until it is pointed at.
  const band = (part: DriveBand, edge: "before" | "after") => (
    <span className={styles.driveBand} style={{ height: part.px }} data-drive={edge} data-drive-minutes={part.minutes} title={part.label}>
      <span className={styles.driveLabel} style={{ color: colors.text }}>{part.minutes} min</span>
    </span>
  );
  // With its drive, the block is drawn from the service color: the visit solid, the drive the same color, lighter.
  const blockStyle: CSSProperties & Record<"--svc", string> = { "--svc": colors.color, color: colors.text, ...timelineStyle };
  const cardStyle: CSSProperties = { borderColor: colors.border, borderLeftColor: colors.color, background: colors.tint, color: colors.text, ...timelineStyle };
  return (
    <button
      className={`${styles.card} ${timelineStyle ? styles.timelineCard : ""} ${drive ? styles.driveBlock : ""} ${emphasis === undefined ? "" : EMPHASIS_CLASS[emphasis] ?? ""} ${ifSaved === undefined ? "" : styles.retimedCard} ${stand === undefined ? "" : STAND_CLASS[stand] ?? ""}`}
      style={drive ? blockStyle : cardStyle}
      title={stand === "returns" ? `Put ${appointment.customerName} back where it is now`
        : stand === "held" ? `${appointment.customerName}, ${workOrderLabel(appointment.workOrder)}. Put the moving visit back, save or cancel it to pick this one.`
        : `${appointment.customerName}, ${workOrderLabel(appointment.workOrder)}`}
      type="button"
      data-appointment-id={appointment.id}
      data-emphasis={emphasis}
      data-retimed={ifSaved === undefined ? undefined : "true"}
      data-stand={stand}
      {...laneData(lane)}
      onPointerDown={drag ? (event) => drag.press(appointment, event) : undefined}
      onClick={() => { if (!drag?.clickSuppressed()) onSelect(appointment); }}
    >
      {drive?.before && band(drive.before, "before")}
      <span className={styles.cardBody}>
        {layout.kind === "single" ? (
          <span className={styles.visitLine}>
            <span className={styles.visitTime}>{time}</span>
            <span className={styles.visitInlineCustomer}>{appointment.customerName}</span>
          </span>
        ) : (
          <span className={styles.visitLine}>
            <span className={styles.visitTime}>{time}</span>
            {layout.place && <span className={styles.visitPlace} data-card-place>
              <MapPin size={10} aria-hidden />
              <span className={styles.visitZip}>{appointment.postalCode}</span>
            </span>}
          </span>
        )}
        {layout.kind === "stacked" && <span className={styles.visitCustomer}>{appointment.customerName}</span>}
        {/* The time a picked place would give the visit takes the account line, so the card stays its booked height. */}
        {caption !== undefined ? <span className={`${styles.cardWas} ${styles.visitWas}`} data-subject-caption>{caption}</span>
          : ifSaved !== undefined ? <span className={`${styles.cardWas} ${styles.visitWas}`}>{ifSaved} if saved</span>
          : layout.kind === "stacked" && layout.thirdLine !== null && <span className={styles.visitMeta} data-card-meta>
            {layout.thirdLine === "account" ? cardAccountLine(appointment.accountNumber, label) : label}
          </span>}
        {description !== null && <span className={styles.visitDescription} style={{ WebkitLineClamp: description.lines }} data-card-description>
          {description.text}
        </span>}
      </span>
      {drive?.after && band(drive.after, "after")}
    </button>
  );
}

function TimelineCell({
  day,
  technician,
  entries,
  absences,
  timelineStart,
  timelineEnd,
  timezone,
  onSelect,
  drag,
  dropState,
  overlay,
  drives,
  ifSaved,
  lunch,
  unheld,
  hourPx,
  drawsEnd,
  last,
}: {
  day: string;
  technician: ScheduleTechnician;
  entries: ScheduleAppointment[];
  absences: ScheduleAbsence[];
  timelineStart: number;
  timelineEnd: number;
  timezone: string;
  onSelect: (appointment: ScheduleAppointment) => void;
  drag: CardDrag;
  /** While a card is dragged: whether this cell can take it, and whether the pointer is over it. */
  dropState: "none" | "valid" | "over";
  /** While a job or an appointment is being placed: this day's places, the preview of the chosen start and the subject. */
  overlay?: CellOverlay;
  /**
   * The drive around each visit, on the day view once it is in, with the client's lunch order, which says which visit
   * each leg between two visits is drawn with; a visit without one is drawn on its own.
   */
  drives?: { visits: Map<string, VisitDrive>; order: LunchOrder };
  /** The start the picked place would give each visit it moves; the visits stay drawn at their booked times. */
  ifSaved?: ReadonlyMap<string, string>;
  /**
   * The technician's unpaid lunch as the scheduler places it around the planned starts, on the day view once the drive
   * is in. The drive beside it is drawn on the side the lunch order in `drives` puts it.
   */
  lunch?: { start: string; end: string } | null;
  /**
   * The day does not hold at its planned starts (spec 1.13.0), with the reason and the lunch window it carries: marked
   * across that window in place of a lunch, so a day without room for lunch is named rather than drawn without one.
   */
  unheld?: { reason: UnheldReason; window: { start: string; end: string } | null } | null;
  /** The height of an hour, sized by the day grid so the whole day fits its space. */
  hourPx: number;
  /**
   * Whether the day stops short of the grid's bottom (its hours held to the tallest readable), so it draws its own last
   * line. A day that fills the grid ends on the frame's edge, which is that line.
   */
  drawsEnd: boolean;
  /** Whether this is the right-most column, whose right edge is the frame's, so it draws no line of its own there. */
  last: boolean;
}) {
  const daily = scheduleDay(technician, day);
  const lunchStart = lunch ? minuteOfDay(lunch.start, timezone) : null, lunchEnd = lunch ? minuteOfDay(lunch.end, timezone) : null;
  const unheldWindow = unheld?.window ?? null;
  const unheldStart = unheldWindow ? Math.max(minuteOfDay(unheldWindow.start, timezone), timelineStart) : null;
  const unheldEnd = unheldWindow ? Math.min(minuteOfDay(unheldWindow.end, timezone), timelineEnd) : null;
  const px = (minute: number) => ((minute - timelineStart) / 60) * hourPx;
  const closed = !daily.member || !daily.available;
  const timelineHeight = ((timelineEnd - timelineStart) / 60) * hourPx;
  const shiftStart = Math.max(daily.shiftStartMin ?? timelineStart, timelineStart);
  const shiftEnd = Math.min(daily.shiftEndMin ?? timelineStart, timelineEnd);
  const shiftTop = ((shiftStart - timelineStart) / 60) * hourPx;
  const shiftHeight = Math.max(0, ((shiftEnd - shiftStart) / 60) * hourPx);
  const hourCount = (timelineEnd - timelineStart) / 60;
  // The drive leg the lunch separates from its visit, so the day reads in the client's lunch order.
  let split: LunchSplit | null = null;
  if (lunch && lunchStart !== null && lunchEnd !== null && drives !== undefined) {
    const visits = entries.flatMap(appointment => {
      const drive = drives.visits.get(appointment.id);
      return drive === undefined ? [] : [{ id: appointment.id, start: minuteOfDay(appointment.plannedStart, timezone),
        end: minuteOfDay(appointment.plannedEnd, timezone), drive }];
    }).sort((left, right) => left.start - right.start);
    split = lunchSplit(visits, { start: lunchStart, end: lunchEnd, order: drives.order });
  }
  // Where each visit's block sits: from the drive in through the visit to the end of the drive out, when drives are in.
  const cards = entries.map(appointment => {
    const plannedStart = minuteOfDay(appointment.plannedStart, timezone);
    const plannedEnd = minuteOfDay(appointment.plannedEnd, timezone);
    const legs = drives?.visits.get(appointment.id);
    const drive = legs === undefined || drives === undefined ? undefined : attachedDrive(legs, drives.order);
    let timelineStyle: { top: number; height: number }, block: { before: DriveBand | null; after: DriveBand | null } | undefined;
    // The visit's own height inside the card, which decides the lines it has room for: the whole card without drives.
    let bodyPx: number;
    let detached: { edge: "before" | "after"; top: number; band: DriveBand } | null = null;
    if (drive === undefined) {
      const visibleStart = Math.max(plannedStart, timelineStart);
      const visibleEnd = Math.min(plannedEnd, timelineEnd);
      timelineStyle = { top: px(visibleStart) + CARD_INSET_PX, height: Math.max(minCardPx(hourPx), px(visibleEnd) - px(visibleStart) - 2 * CARD_INSET_PX) };
      bodyPx = timelineStyle.height;
    } else {
      // The block runs from the drive in through the visit to the end of the drive out, each when the lunch order draws
      // it with this visit, less a leg the lunch separates: that one is drawn on its own, against the lunch.
      const cut = split?.appointmentId === appointment.id ? split.edge : null;
      const before = cut === "before" ? null : drive.before, after = cut === "after" ? null : drive.after;
      const blockStart = Math.max(plannedStart - (before?.minutes ?? 0), timelineStart);
      const blockEnd = Math.min(plannedEnd + (after?.minutes ?? 0), timelineEnd);
      const top = px(blockStart), bottom = Math.max(px(blockEnd), top);
      timelineStyle = { top, height: bottom - top };
      bodyPx = Math.max(0, px(Math.min(plannedEnd, timelineEnd)) - px(Math.max(plannedStart, timelineStart)));
      block = {
        before: before === null ? null : { px: Math.max(0, px(plannedStart) - top), minutes: before.minutes,
          label: driveLabel(before.minutes, { from: before.from }) },
        after: after === null ? null : { px: Math.max(0, bottom - px(plannedEnd)), minutes: after.minutes, label: driveLabel(after.minutes, { to: after.to }) },
      };
      if (cut !== null && lunchStart !== null && lunchEnd !== null) {
        const part = cut === "after" ? drive.after : drive.before;
        if (part === null) throw new Error(`The lunch split the drive ${cut} ${appointment.id}, which is not drawn with it`);
        const leg = { minutes: part.minutes, label: "to" in part ? driveLabel(part.minutes, { to: part.to }) : driveLabel(part.minutes, { from: part.from }) };
        // After lunch the drive starts as it ends; before lunch the drive in ends as it starts.
        const start = Math.max(cut === "after" ? lunchEnd : lunchStart - leg.minutes, timelineStart);
        const end = Math.min(cut === "after" ? lunchEnd + leg.minutes : lunchStart, timelineEnd);
        detached = { edge: cut, top: px(start), band: { px: Math.max(0, px(end) - px(start)), ...leg } };
      }
    }
    return { appointment, timelineStyle, bodyPx, block, detached };
  });
  // The places this technician-day could take, each over the time the subject would take there.
  const windowBoxes = (overlay?.windows ?? []).map(window => {
    const top = px(Math.max(window.startMinute, timelineStart)) + CARD_INSET_PX;
    const height = Math.max(minCardPx(hourPx), px(Math.min(window.startMinute + window.durationMinutes, timelineEnd)) - top - CARD_INSET_PX);
    return { window, top, height };
  });
  // The preview's extent: with its road legs it is drawn like a booked visit, from the drive in to the end of the drive on.
  const ghost = overlay?.ghost ?? null;
  const ghostBox = ghost === null ? null : ghost.bands === null
    ? { top: px(Math.max(ghost.startMinute, timelineStart)) + CARD_INSET_PX,
      bottom: px(Math.max(ghost.startMinute, timelineStart)) + CARD_INSET_PX + Math.max(minCardPx(hourPx), (ghost.durationMinutes / 60) * hourPx - 2 * CARD_INSET_PX) }
    : { top: px(Math.max(ghost.startMinute - (ghost.bands.before?.minutes ?? 0), timelineStart)),
      bottom: px(Math.min(ghost.startMinute + ghost.durationMinutes + (ghost.bands.after?.minutes ?? 0), timelineEnd)) };
  // While places are shown, what overlaps shares the column in lanes, calendar style; otherwise every shape is full width.
  const lanes = windowBoxes.length === 0 && (ghostBox === null || ghost?.hover !== false) ? new Map<string, LanePlace>() : laneLayout([
    ...cards.map(({ appointment, timelineStyle }): LaneItem => ({ id: appointment.id, top: timelineStyle.top, bottom: timelineStyle.top + timelineStyle.height })),
    ...windowBoxes.map(({ window, top, height }): LaneItem => ({ id: `window:${window.key}`, top, bottom: top + height })),
    ...(ghostBox === null || ghost?.hover !== false ? [] : [{ id: GHOST_ID, top: ghostBox.top, bottom: ghostBox.bottom }]),
  ]);
  const windowTint: Partial<Record<"--place" | "--place-text" | "--place-soft", string>> = overlay?.colors == null ? {}
    : { "--place": overlay.colors.color, "--place-text": overlay.colors.text, "--place-soft": overlay.colors.border };
  // While a card is dragged, the column that would take it is outlined in the subject's reason code color, as its
  // preview is; without one, in the brand color.
  const dropTint: Partial<Record<"--drop" | "--drop-soft" | "--drop-wash", string>> = overlay?.colors == null ? {}
    : { "--drop": overlay.colors.color, "--drop-soft": overlay.colors.border, "--drop-wash": overlay.colors.tint };
  /** How a card stands out: the one in hand is a trace; the subject stays selected, so the slot it leaves is plain; the rest dim. */
  const emphasisOf = (id: string): { emphasis?: CardEmphasis } => {
    // A moved visit's picked place in hand leaves its old slot selected, as the target that puts it back.
    if (drag.draggingId === id && !(overlay?.picked === true && overlay.subjectId === id)) return { emphasis: "trace" };
    if (overlay === undefined) return {};
    return { emphasis: overlay.subjectId === id ? "selected" : "dimmed" };
  };
  /** Once a move has a place picked, its old slot puts it back, and while it is held there every other visit waits. */
  const standOf = (id: string): { stand?: CardStand } => {
    if (overlay === undefined || overlay.subjectId === null || !overlay.picked) return {};
    if (overlay.subjectId === id) return { stand: "returns" };
    return overlay.holding ? { stand: "held" } : {};
  };

  return (
    <div
      className={`${styles.cell} ${last ? styles.lastColumn : ""} ${closed ? styles.closedCell : ""} ${dropState === "valid" ? styles.dropTarget : ""} ${dropState === "over" ? styles.dropOver : ""}`}
      style={{ height: timelineHeight, ...dropTint }}
      data-drop-technician={technician.id}
      data-drop-date={day}
      data-drop-start-minute={timelineStart}
      data-drop-hour-px={hourPx}
    >
      {!daily.member && <span className={styles.subtle}>Assigned to another metro</span>}
      {!closed && (
        <div
          className={styles.shiftBand}
          style={{ top: shiftTop, height: shiftHeight }}
          aria-label={`${technician.name} shift ${formatMinuteOfDay(shiftStart)} to ${formatMinuteOfDay(
            shiftEnd
          )}`}
        />
      )}
      {/* The hours between the edges: the first hour's line is the column heads' bottom border, and the last is the
          frame's bottom edge, or the end drawn below when the day stops short of it. */}
      {Array.from({ length: Math.max(0, hourCount - 1) }, (_, index) => (
        <span
          className={styles.hourLine}
          style={{ top: (index + 1) * hourPx }}
          aria-hidden="true"
          key={index}
          data-hour-line={timelineStart + (index + 1) * 60}
        />
      ))}
      {drawsEnd && <span className={styles.dayEnd} aria-hidden="true" data-day-end={timelineEnd} />}
      {absences.map((absence) => <div key={`${absence.date}-${absence.startMin}`} className={styles.absenceBand}
        style={{ top: ((absence.startMin - timelineStart) / 60) * hourPx,
          height: ((absence.endMin - absence.startMin) / 60) * hourPx }}
        aria-label={`Approved time off ${formatMinuteOfDay(absence.startMin)} to ${formatMinuteOfDay(absence.endMin)}`}>
        Time off {formatMinuteOfDay(absence.startMin)} to {formatMinuteOfDay(absence.endMin)}
      </div>)}
      {lunchStart !== null && lunchEnd !== null && <div className={`${styles.lunchBlock} ${overlay === undefined ? "" : styles.dimmedCard ?? ""}`}
        data-lunch-technician={technician.id} data-emphasis={overlay === undefined ? undefined : "dimmed"}
        style={{ top: px(lunchStart), height: ((lunchEnd - lunchStart) / 60) * hourPx }}
        aria-label={`${technician.name} lunch ${formatMinuteOfDay(lunchStart)} to ${formatMinuteOfDay(lunchEnd)}`}>
        <span className={styles.cardTime}>
          <Utensils size={11} strokeWidth={2.25} aria-hidden="true" />
          <span data-lunch-time>{formatMinuteOfDay(lunchStart)} - {formatMinuteOfDay(lunchEnd)}</span>
        </span>
        <span className={styles.cardCustomer}>Lunch</span>
      </div>}
      {unheld && unheldStart !== null && unheldEnd !== null && unheldEnd > unheldStart && <div className={styles.unheldBand}
        data-unheld-technician={technician.id} data-unheld-reason={unheld.reason} role="note"
        style={{ top: px(unheldStart), height: ((unheldEnd - unheldStart) / 60) * hourPx }}
        aria-label={`${technician.name}: ${UNHELD_REASON_TEXT[unheld.reason]} between ${formatMinuteOfDay(unheldStart)} and ${formatMinuteOfDay(unheldEnd)}`}>
        <span className={styles.unheldLabel}>
          <TriangleAlert size={11} strokeWidth={2.25} aria-hidden="true" />
          {UNHELD_REASON_TEXT[unheld.reason]}
        </span>
      </div>}
      {closed && entries.length === 0 && <span className={styles.closedLabel}>No service</span>}
      {cards.map(({ appointment, timelineStyle, bodyPx, block, detached }) => {
        const colors = appointment.serviceColor;
        const lane = lanes.get(appointment.id);
        const saving = ifSaved?.get(appointment.id);
        const subject = overlay !== undefined && overlay.subjectId === appointment.id;
        return (
          <Fragment key={appointment.id}>
          {detached !== null && <span className={styles.detachedDrive} data-drive={detached.edge} data-drive-detached={appointment.id}
            data-drive-minutes={detached.band.minutes} title={detached.band.label}
            style={{ "--svc": colors.color, top: detached.top, height: detached.band.px } as CSSProperties & Record<"--svc", string>}>
            <span className={styles.driveLabel} style={{ color: colors.text }}>{detached.band.minutes} min</span>
          </span>}
          <AppointmentCard
            appointment={appointment}
            timezone={timezone}
            onSelect={onSelect}
            timelineStyle={{ ...timelineStyle, ...laneStyle(lane) }}
            bodyPx={bodyPx}
            drive={block}
            {...(saving === undefined ? {} : { ifSaved: formatTime(saving, timezone) })}
            {...(subject && overlay.caption !== null ? { caption: overlay.caption } : {})}
            {...(lane === undefined ? {} : { lane })}
            {...emphasisOf(appointment.id)}
            {...standOf(appointment.id)}
            drag={{ press: drag.press, clickSuppressed: drag.clickSuppressed }}
          />
          {/* The visit being moved keeps its details a click away, on its own card, while it is not in the user's hand. It
              sits over the visit's own time, never over the drive drawn above or below it, at the same size on any visit. */}
          {subject && overlay.onDetails !== null && drag.draggingId === null && <span className={styles.subjectFrame} data-subject-frame
            style={{ top: timelineStyle.top + (block?.before?.px ?? 0), height: bodyPx, ...laneStyle(lane) }}>
            <button type="button" className={styles.subjectDetails} onClick={overlay.onDetails}
              aria-label={`Details for ${appointment.customerName}`}>Details</button>
          </span>}
          </Fragment>
        );
      })}
      {windowBoxes.map(({ window, top, height }) => {
        // Shaded in the subject's reason code color, so its places read as its own; without one, in the brand color.
        const lane = lanes.get(`window:${window.key}`);
        // A move's window says its time, Best on the best one, and the drive it adds; a job's says it against the best.
        if (overlay?.moving === true) return (
          <button key={window.key} type="button" data-place-window={window.key} data-place-best={window.best ? "true" : undefined}
            data-place-changes={window.changesWindow ? "true" : undefined}
            className={`${styles.placeWindow} ${styles.placeWindowStack} ${window.best ? styles.placeWindowBest : ""} ${window.changesWindow ? styles.placeWindowChanges : ""}`}
            {...laneData(lane)} style={{ top, height, ...laneStyle(lane), ...windowTint }} onClick={() => overlay.onChoose(window.spot, window.plannedStart)}
            aria-label={`${window.time}, ${window.best ? "best, " : ""}${window.drive}${window.changesWindow ? ", changes the window" : ""}, on ${technician.name}'s route`}>
            <span className={styles.placeWindowLine}>
              <span className={styles.placeWindowTime}>{window.time}</span>{window.best && <> <span className={styles.placeWindowTag}>Best</span></>}
            </span>{" "}
            <span>{window.drive}</span>
            {window.changesWindow && <> <span className={styles.placeWindowNote}>Changes the window</span></>}
          </button>
        );
        return (
          <button key={window.key} type="button" data-place-window={window.key} data-place-best={window.best ? "true" : undefined}
            className={`${styles.placeWindow} ${window.best ? styles.placeWindowBest : ""}`} {...laneData(lane)}
            style={{ top, height, ...laneStyle(lane), ...windowTint }} onClick={() => overlay?.onChoose(window.spot, window.plannedStart)}
            aria-label={`${window.time}, ${window.label}, on ${technician.name}'s route`}>
            <span className={styles.placeWindowTime}>{window.time}</span> {window.label}
          </button>
        );
      })}
      {overlay?.ghost != null && ghostBox !== null && (() => {
        const ghost = overlay.ghost;
        const kinds = ghost.hover ? { "data-hover-ghost": ghost.kind } : { "data-placement-ghost": ghost.kind };
        // A picked place is drawn in the subject's service color, as it would be booked; one that cannot hold stays red.
        const service = ghost.colors !== null && ghost.ok ? ghost.colors : null;
        const classes = `${styles.placementGhost} ${ghost.hover ? styles.hoverGhost : ""} ${ghost.ok ? "" : styles.placementGhostProblem} ${ghost.onPress === null ? "" : styles.ghostMovable} ${service === null ? "" : styles.ghostService}`;
        const tint: Partial<Record<"--svc" | "--svc-tint" | "--svc-text" | "--svc-drive", string>> = service === null ? {}
          : { "--svc": service.color, "--svc-tint": service.tint, "--svc-text": service.text, "--svc-drive": service.drive };
        const detail = ghost.detail === null ? null : <span className={styles.ghostDetail}>{ghost.detail}</span>;
        // The chosen place can be picked up and dropped again, as often as needed, until Save or Cancel.
        const grab = ghost.onPress === null ? {} : { onPointerDown: ghost.onPress, title: "Drag to try another place" };
        // The preview of a picked place shares the column with what it overlaps. The one under the pointer is drawn on top,
        // across the column, except over a place window: there it takes the window's own lane, as a drop there would.
        const lane = !ghost.hover ? lanes.get(GHOST_ID) : ghost.place === null ? undefined : lanes.get(`window:${ghost.place}`);
        const bands = ghost.bands;
        // A clean pick's Save sits inside the visit's own time on the preview; only a warning, with its tick and Save,
        // or a reason it cannot be saved, hangs below it.
        const pick = ghost.pick;
        const saveInside = pick !== null && pick.warnings.length === 0;
        const foot = pick === null || (saveInside && pick.problem === null && pick.error === null) ? null
          : <GhostFoot pick={pick} kind={ghost.kind} withSave={!saveInside} placement={ghostFootPlace(ghostBox, timelineHeight)} style={{ ...laneStyle(lane), ...tint }} />;
        const visit = { top: px(Math.max(ghost.startMinute, timelineStart)), bottom: px(Math.min(ghost.startMinute + ghost.durationMinutes, timelineEnd)) };
        const inside = saveInside && pick !== null ? <span className={styles.ghostSaveFrame} data-ghost-save data-placement-state={ghost.kind}
          style={{ top: visit.top, height: Math.max(0, visit.bottom - visit.top), ...laneStyle(lane) }}>
          <GhostSave pick={pick} />
        </span> : null;
        if (bands === null) return (<>
          <div className={classes} {...kinds} {...grab} {...laneData(lane)}
            style={{ top: ghostBox.top, height: ghostBox.bottom - ghostBox.top, ...laneStyle(lane), ...tint }}>
            {detail}{ghost.label}
          </div>
          {inside}
          {foot}
        </>);
        // With its road legs, the preview is drawn like a booked visit: the visit with the legs the lunch order draws with it.
        const { top, bottom } = ghostBox;
        const visitTop = px(ghost.startMinute), visitBottom = px(ghost.startMinute + ghost.durationMinutes);
        return (<>
          <div className={`${classes} ${styles.ghostBlock}`} {...kinds} {...grab} {...laneData(lane)}
            style={{ top, height: Math.max(bottom - top, 0), ...laneStyle(lane), ...tint }}>
            {bands.before !== null && <span className={styles.ghostDrive} style={{ height: Math.max(0, visitTop - top) }} data-drive="before">
              <span className={styles.driveLabel}>{bands.before.label}</span>
            </span>}
            <span className={styles.ghostBody}>{detail}{ghost.label}</span>
            {bands.after !== null && <span className={styles.ghostDrive} style={{ height: Math.max(0, bottom - visitBottom) }} data-drive="after">
              <span className={styles.driveLabel}>{bands.after.label}</span>
            </span>}
          </div>
          {inside}
          {foot}
        </>);
      })()}
    </div>
  );
}

/** The lane id of the picked place's preview, which shares the column with what it overlaps. */
const GHOST_ID = "ghost";

/** The room a picked place's foot needs below it; with less left in the day, the foot is drawn above the place. */
const GHOST_FOOT_PX = 72;

/** Where a picked place's foot goes: under the preview, or over it when the day ends too soon below. */
function ghostFootPlace(box: { top: number; bottom: number }, timelineHeight: number): { top: number } | { bottom: number } {
  return box.bottom + GHOST_FOOT_PX > timelineHeight ? { bottom: timelineHeight - box.top } : { top: box.bottom };
}

/**
 * A moved visit's picked place, as its foot says it: any policy its place breaks, each with the tick that acknowledges
 * it, a place that cannot hold, Save, and why a save failed. The tick and Save share a line when the column has room.
 */
interface GhostPick {
  warnings: { key: "promise" | "today"; text: string; label: string; checked: boolean; onCheck: (checked: boolean) => void }[];
  /** Why the place cannot hold, when it cannot: it can be dropped there but never saved. */
  problem: string | null;
  savable: boolean; byEnter: boolean; saving: boolean;
  /** Why the last save was refused, or null. */
  error: string | null;
  onSave: () => void;
}

/** A moved visit's Save, the same size wherever it sits. A press on it never picks the place up. */
function GhostSave({ pick }: { pick: GhostPick }) {
  return <button className={styles.ghostSave} type="button" disabled={!pick.savable} onClick={pick.onSave}
    onPointerDown={event => event.stopPropagation()} aria-keyshortcuts={pick.byEnter ? "Enter" : undefined}>{pick.saving ? "Saving..." : "Save"}</button>;
}

/**
 * The foot under a moved visit's picked place: a warning with its tick and Save on the tick's line (`withSave`), a reason
 * the place cannot be saved, or why a save failed. A clean pick has no foot: its Save sits inside the visit's own time.
 */
function GhostFoot({ pick, kind, withSave, placement, style }: {
  pick: GhostPick; kind: string; withSave: boolean; placement: { top: number } | { bottom: number }; style: CSSProperties;
}) {
  const save = <GhostSave pick={pick} />;
  const last = pick.warnings.length - 1;
  return (
    <div className={`${styles.ghostFoot} ${"bottom" in placement ? styles.ghostFootAbove : ""} ${pick.warnings.length > 0 || pick.problem !== null ? styles.ghostFootWarn : ""}`}
      style={{ ...placement, ...style }} data-ghost-foot data-placement-state={kind} onPointerDown={event => event.stopPropagation()}>
      {pick.problem !== null && <p className={styles.ghostFootText} role="alert">{pick.problem} It can be dropped here, but not saved.</p>}
      {pick.warnings.map((warning, index) => (
        <div key={warning.key} className={styles.ghostWarning} role="alert" data-ghost-warning={warning.key}>
          <strong className={styles.ghostFootText}>{warning.text}</strong>
          <div className={styles.ghostActions}>
            <label className={styles.ghostAcknowledge}>
              <input type="checkbox" checked={warning.checked} onChange={event => warning.onCheck(event.target.checked)} />
              {warning.label}
            </label>
            {index === last && save}
          </div>
        </div>
      ))}
      {withSave && pick.warnings.length === 0 && <div className={styles.ghostActions}>{save}</div>}
      {pick.error !== null && <p className={styles.ghostFootError} role="alert">{pick.error}</p>}
    </div>
  );
}

/**
 * A place the subject could go on this technician-day, from the sidebar's best places: drawn over the time it would
 * take, striped so it never reads as a visit, and clicked to pick it.
 */
interface PlaceWindow {
  key: string; spot: Spot; plannedStart: string; startMinute: number; durationMinutes: number;
  /** The start as the window says it, and how it compares with the best place ("Best, +9 min", "+5 min vs best"). */
  time: string; label: string; best: boolean;
  /** The drive the place adds ("+9 min drive"), and whether its start leaves the promised window: what a move's window says. */
  drive: string; changesWindow: boolean;
}
interface CellOverlay {
  /**
   * The best places on this technician-day, less the one picked while its preview stands in it. While the preview is in
   * hand, the one picked is drawn too, so the place it came from stays until the move is saved or let go of.
   */
  windows: PlaceWindow[];
  /** Whether a visit is being moved: its windows, its picked place's Save and its warnings are drawn here, not in the sidebar. */
  moving: boolean;
  /**
   * The chosen start's preview, or while dragging, where a drop under the pointer would land (`hover`, with `detail`
   * saying the start and the drive). `bands` are the drive in and on the lunch order draws with it, null with no road route;
   * `onPress` picks the chosen place up again.
   */
  ghost: { startMinute: number; durationMinutes: number; label: string; kind: string; ok: boolean; bands: GhostBands | null;
    hover: boolean; detail: string | null; onPress: ((event: ReactPointerEvent) => void) | null;
    /** The subject's service color, which a picked place is drawn in; null draws it in the brand color. */
    colors: ServiceColor | null;
    /** A moved visit's picked place: its warnings and Save, drawn under it. Null while dragging, and for a job. */
    pick: GhostPick | null;
    /**
     * While dragging, the place window a drop would take, as its `data-place-window` names it: the preview is drawn in
     * that window's lane, never across what shares the column with it. Null anywhere else, and for a picked place.
     */
    place: string | null } | null;
  /** The appointment being moved: drawn selected where it is booked, before and after a place is picked. */
  subjectId: string | null;
  /** What the moved visit's own card says in place of its last line while its places load, or null. */
  caption: string | null;
  /** Opens the moved visit's details, from a button on its card; null for a job. */
  onDetails: (() => void) | null;
  /** Whether a place has been picked, so the preview, not the subject's booked slot, is what stands out. */
  picked: boolean;
  /** Whether the move holds the selection: a new place is picked, so no other visit can be picked up until it is put back. */
  holding: boolean;
  /** The subject's service color, which its places and its picked place are drawn in; null draws them in the brand color. */
  colors: ServiceColor | null;
  onChoose: (spot: Spot, plannedStart: string | null) => void;
}

type CardDrag = { press: (appointment: ScheduleAppointment, event: ReactPointerEvent) => void; clickSuppressed: () => boolean; draggingId: string | null };

/** What a gap says against the recommendation; a gap with no road route or no start says so instead. */
function gapLabel(gap: InsertionGap, key: string, best: Fit | null): string {
  if (gap.addedBufferedMinutes === undefined) return addedDriveText(gap);
  if (gap.starts.length === 0) return "No start fits";
  if (best !== null && best.key === key) return `Best, ${addedDriveText(gap)}`;
  return best === null ? addedDriveText(gap) : relativeToBest(gap.addedBufferedMinutes, best);
}

/** The drive drawn on a preview: in (only when it is first of its stretch) and on, each with its label. */
interface GhostBands { before: { minutes: number; label: string } | null; after: { minutes: number; label: string } | null }

/** Where a drop under the pointer would land, for the preview drawn while dragging. */
interface Hover {
  technicianId: string; date: string; who: string; gapKey: string | null; startMinute: number | null; durationMinutes: number;
  kind: string; ok: boolean; detail: string;
  /** The gap and start a drop would take, when a start fits there. */
  spot: Spot | null;
  plannedStart: string | null;
}

/** What a drag carries: an appointment to move, or a job waiting for the calendar. */
type DragItem = { kind: "appointment"; appointment: ScheduleAppointment } | { kind: "job"; job: ScheduleJob };

/**
 * Whether a technician works this day in this metro, which the column header shows by its shade alone: the column says
 * why not ("Assigned to another metro", or "No service").
 */
function worksOn(technician: ScheduleTechnician, date: string): boolean {
  const day = scheduleDay(technician, date);
  return day.member && day.available && day.shiftStartMin != null && day.shiftEndMin != null;
}

/**
 * One day with a column per technician and one time axis down the left, so appointments at the same time line up
 * across technicians. A technician who is off keeps a muted column, so columns do not shift from day to day.
 */
/**
 * The clock in whole minutes, for the current time line: it ticks at each minute's start and when the tab is shown
 * again (a hidden tab's timers run late). The server has no today to draw, so the line appears once hydrated.
 */
function subscribeMinute(onTick: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => { timer = setTimeout(() => { onTick(); schedule(); }, msToNextMinute(new Date())); };
  const shown = () => { if (document.visibilityState === "visible") onTick(); };
  schedule();
  document.addEventListener("visibilitychange", shown);
  return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", shown); };
}

function useMinute(): number | null {
  return useSyncExternalStore(subscribeMinute, () => Math.floor(Date.now() / 60_000), () => null);
}

function DayGrid({
  date,
  technicians,
  byCell,
  absences,
  timelineStart,
  timelineEnd,
  timezone,
  onSelect,
  drag,
  dropState,
  overlay,
  drive,
  visitDrives,
  ifSaved,
  onEmptyClick,
  onEmptyDoubleClick,
}: {
  date: string;
  technicians: ScheduleTechnician[];
  byCell: Map<string, ScheduleAppointment[]>;
  absences: ScheduleAbsence[];
  timelineStart: number;
  timelineEnd: number;
  timezone: string;
  onSelect: (appointment: ScheduleAppointment) => void;
  drag: CardDrag;
  dropState: (technicianId: string, date: string) => "none" | "valid" | "over";
  overlay: (technicianId: string, date: string) => CellOverlay | undefined;
  drive: DriveState;
  /** The drive around each visit as drawn, with any placement preview applied. */
  visitDrives: Map<string, VisitDrive> | undefined;
  /** The start the picked place would give each visit it moves, shown on the card at its booked time. */
  ifSaved: ReadonlyMap<string, string>;
  /** A click on a technician's timeline that lands on no visit, place, preview or control; `detail` counts the clicks in a row. */
  onEmptyClick: (detail: number) => void;
  /** A double click on open time in a technician's column. */
  onEmptyDoubleClick: () => void;
}) {
  const hours = Array.from({ length: Math.max(1, (timelineEnd - timelineStart) / 60) }, (_, index) => timelineStart + index * 60);
  // Every technician's column fits the width, sharing it evenly, so none is cut off at the edge; narrow cards drop
  // the pin before the ZIP and cut their lines short (calendar.module.css).
  const columns: CSSProperties = { gridTemplateColumns: `58px repeat(${Math.max(1, technicians.length)}, minmax(0, 1fr))` };
  // The hour height that fits the whole day in the space the page gives the grid, measured before paint and on resize.
  const [hourPx, setHourPx] = useState(DEFAULT_HOUR_PX);
  // False until the grid has measured itself, which happens only in the browser once hydrated: until then the server's
  // layout at the default hour shows, its visits are not yet where they will settle, and pressing them does nothing.
  const [fitted, setFitted] = useState(false);
  // Whether the day reaches the grid's bottom, ending on the frame's edge; until measured, and when its hours are held
  // to the tallest readable, it stops short and draws its own end.
  const [fills, setFills] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const cornerRef = useRef<HTMLDivElement>(null);
  const hourSpan = (timelineEnd - timelineStart) / 60;
  // The current time, drawn only when the day on screen is the metro's today and the time is within its hours.
  const minute = useMinute();
  const now = minute === null ? null : nowMinute(date, timezone, timelineStart, timelineEnd, new Date(minute * 60_000));
  const nowTop = now === null ? null : ((now - timelineStart) / 60) * hourPx;
  // Each hour's label sits on its line, as the visits' times do.
  const marks = hourMarks(timelineStart, timelineStart + hours.length * 60, hourPx);
  useLayoutEffect(() => {
    const grid = gridRef.current, corner = cornerRef.current;
    if (grid === null || corner === null) return;
    const fit = () => {
      // Measured to the fraction of a pixel, since the day is sized to end on the grid's bottom edge: the grid's height
      // less a sideways scrollbar (offsetHeight and clientHeight round alike, so their difference is the bar's), less
      // the column heads.
      const available = grid.getBoundingClientRect().height - (grid.offsetHeight - grid.clientHeight) - corner.getBoundingClientRect().height;
      const fitted = fittedHourPx(available, hourSpan);
      if (fitted !== null) { setHourPx(fitted); setFills(dayFillsSpace(available, hourSpan, fitted)); setFitted(true); }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [hourSpan]);
  return (
    <div ref={gridRef} className={styles.dayGrid} style={columns} aria-label="Daily technician schedule" data-schedule-view="day" data-hour-px={hourPx}
      data-hour-fitted={fitted} onClick={event => {
        // Anywhere on the calendar counts, but not the click a drag's release fires, nor one on anything that acts.
        const target = event.target;
        if (drag.clickSuppressed() || !(target instanceof Element)) return;
        if (target.closest(ACTS) !== null) return;
        onEmptyClick(event.detail);
      }} onDoubleClick={event => {
        // Only open time in a technician's column: not the heads, the hours or anything that acts.
        const target = event.target;
        if (!(target instanceof Element) || target.closest(ACTS) !== null || target.closest("[data-drop-technician]") === null) return;
        onEmptyDoubleClick();
      }}>
      {/* The corner over the time axis is left blank: the hour labels say what the axis is. */}
      <div ref={cornerRef} className={styles.dayCorner} aria-hidden="true" data-day-corner />
      {technicians.map((technician, index) => {
        // A day that does not hold at its planned starts is named in the header too, which visits never cover.
        const unheld = drive.status === "ready" ? drive.drive.technicians.find(item => item.technicianId === technician.id)?.unheld ?? null : null;
        const last = index === technicians.length - 1;
        return (
          <div className={`${styles.dayColumnHeader} ${last ? styles.lastColumn : ""} ${worksOn(technician, date) ? "" : styles.closedDayHeader}`}
            style={{ borderTopColor: technician.color }} key={`${technician.id}-header`} data-technician-column={technician.id}>
            <span className={styles.techWho}>
              {/* In the technician's color, as on the map, so a column and a route read as the same person; a photo is ringed in it. */}
              <span className={styles.techAvatar} aria-hidden="true" data-technician-avatar
                style={{ background: technician.color, ...(technician.photoUrl === null ? {} : { boxShadow: `0 0 0 1.5px ${technician.color}` }) }}>
                <AvatarPhoto src={technician.photoUrl} fallback={initials(technician.name)} /></span>
              {/* Cut short in a narrow column, so the whole name shows on hover. */}
              <span className={styles.techName} title={technician.name}>{technician.name}</span>
              {/* Beside the name, which keeps every head the same height; the band in the column marks where. */}
              {unheld !== null && <span className={styles.techUnheld} data-technician-unheld={unheld.reason} role="img"
                aria-label={UNHELD_REASON_TEXT[unheld.reason]} title={UNHELD_REASON_TEXT[unheld.reason]}>
                <TriangleAlert size={11} strokeWidth={2.5} aria-hidden="true" /></span>}
            </span>
          </div>
        );
      })}
      <div className={styles.timeAxis} style={{ height: hours.length * hourPx }} aria-hidden="true">
        {marks.map((mark) => (
          <Fragment key={mark.minute}>
            {mark.tick && <span className={styles.hourTick} style={{ top: mark.top }} data-hour-tick={mark.minute} />}
            <span className={styles.timeLabel} style={{ top: mark.top }} data-hour-label={mark.minute} data-placement={mark.placement}>
              {formatMinuteOfDay(mark.minute)}
            </span>
          </Fragment>
        ))}
        {now !== null && nowTop !== null && <span className={styles.nowDot} style={{ top: nowTop }} data-now-dot={now} />}
      </div>
      {technicians.map((technician, index) => (
        <TimelineCell
          key={`${technician.id}:${date}`}
          day={date}
          technician={technician}
          entries={byCell.get(`${technician.id}:${date}`) ?? []}
          absences={absences.filter((absence) => absence.technicianId === technician.id && absence.date === date)}
          timelineStart={timelineStart}
          timelineEnd={timelineEnd}
          timezone={timezone}
          onSelect={onSelect}
          drag={drag}
          dropState={dropState(technician.id, date)}
          overlay={overlay(technician.id, date)}
          {...(drive.status === "ready" && visitDrives !== undefined ? { drives: { visits: visitDrives, order: drive.drive.lunchOrder } } : {})}
          ifSaved={ifSaved}
          lunch={drive.status === "ready" ? drive.drive.technicians.find(item => item.technicianId === technician.id)?.lunch : undefined}
          unheld={drive.status === "ready" ? drive.drive.technicians.find(item => item.technicianId === technician.id)?.unheld : undefined}
          hourPx={hourPx}
          drawsEnd={!fills}
          last={index === technicians.length - 1}
        />
      ))}
      {nowTop !== null && <div className={styles.nowLine} style={{ top: nowTop }} aria-hidden="true" data-now-line />}
    </div>
  );
}

/** What a click or double click on the calendar leaves alone: anything that acts, and the placement's previews. */
const ACTS = "button, a, input, select, textarea, label, [data-placement-ghost], [data-hover-ghost]";

function AppointmentPanel({
  appointment,
  timezone,
  onClose,
  onDeleted,
  onWorkOrderSaved,
  moveTargets,
  onCheckMove,
}: {
  appointment: ScheduleAppointment;
  timezone: string;
  onClose: () => void;
  onDeleted: () => void;
  onWorkOrderSaved: () => void;
  /** Technicians working that day who could take the appointment: the keyboard path to the same check as a drag. */
  moveTargets: Array<{ id: string; name: string }>;
  onCheckMove: (targetTechnicianId: string) => void;
}) {
  const [moveTarget, setMoveTarget] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  async function deleteAppointment() {
    const reason = window.prompt(`Reason for cancelling ${appointment.customerName}'s appointment:`);
    if (!reason?.trim()) return;

    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await fetch("/api/schedule/appointments", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: appointment.id, reason: reason.trim() }),
      });
      const result: unknown = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(errorMessage(result) || "Unable to delete appointment.");
      onDeleted();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Unable to delete appointment.");
      setDeleting(false);
    }
  }

  return (
    <div className={styles.panelBackdrop} role="presentation" onMouseDown={onClose}>
      <aside
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-detail-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={styles.panelHeader}>
          <h2 id="schedule-detail-title">Appointment details</h2>
          <button className={styles.close} type="button" aria-label="Close details" onClick={onClose}>
            ×
          </button>
        </div>
        <dl className={styles.detailList}>
          <dt>Customer</dt>
          <dd>{appointment.customerName}</dd>
          <dt>Technician</dt>
          <dd>{appointment.technicianName}</dd>
          <dt>Address</dt>
          <dd>{appointment.addressLine}</dd>
          <dt>Promised arrival window</dt>
          <dd>{formatWindow(appointment, timezone)}</dd>
          <dt>Planned visit</dt>
          <dd>
            {formatTime(appointment.plannedStart, timezone)} - {formatTime(appointment.plannedEnd, timezone)}
          </dd>
          <dt>Appointment ID</dt>
          <dd>{appointment.id}</dd>
        </dl>
        <WorkOrderPanel key={appointment.jobId} jobId={appointment.jobId} workOrder={appointment.workOrder} codeOptions={null} onSaved={onWorkOrderSaved} />
        {moveTargets.length > 0 && (
          <form className={styles.moveCheck} onSubmit={(event) => { event.preventDefault(); if (moveTarget) onCheckMove(moveTarget); }}>
            <label>
              <span>Check a move to</span>
              <select className={styles.select} value={moveTarget} onChange={(event) => setMoveTarget(event.target.value)}>
                <option value="">Choose a technician</option>
                {moveTargets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
              </select>
            </label>
            <button className={styles.button} type="submit" disabled={!moveTarget}>Check move</button>
            <span className={styles.subtle}>Checking saves nothing.</span>
          </form>
        )}
        <div className={styles.panelActions}>
          <Link className={styles.dispatchLink} href={`/work-orders/optimize?date=${appointment.date}`}>
            Optimize this day
          </Link>
          <button className={styles.deleteButton} type="button" disabled={deleting} onClick={deleteAppointment}>
            {deleting ? "Deleting..." : "Delete appointment"}
          </button>
        </div>
        {deleteError && <p className={styles.deleteError} role="alert">{deleteError}</p>}
      </aside>
    </div>
  );
}

/** A version change this soon after this page's own save or undo is its own, not someone else's. */
const OWN_CHANGE_MS = 5_000;
/** How long "The schedule was updated." stays on screen. */
const UPDATED_SHOWN_MS = 8_000;

export default function ScheduleView({
  metroId,
  monday,
  date,
  timezone,
  technicians,
  appointments,
  absences,
  jobs,
  services,
  placeJobId,
  startNew,
  accountsAvailable,
  version,
  filters,
  hiddenTechnicianIds,
  compact,
}: {
  metroId: string;
  /** The Monday of the day's week: places are found across the whole week, so a better day can be offered. */
  monday: string;
  /** The day on screen. */
  date: string;
  timezone: string;
  technicians: ScheduleTechnician[];
  appointments: ScheduleAppointment[];
  absences: ScheduleAbsence[];
  /** Jobs waiting for the calendar, and the services a new job can be for. */
  jobs: ScheduleJob[];
  services: ScheduleService[];
  /** A job to start placing when the page opens, from a "Place on calendar" link. */
  placeJobId: string | null;
  /** Opens the new work order form when the page opens, from a `?new=1` link. */
  startNew: boolean;
  /** Whether the client has WaterFlex accounts to find a customer by. */
  accountsAvailable: boolean;
  /** The schedule's version when this page was rendered; a different one from the portal means it changed since. */
  version: string;
  /** The page's filters. They hide visits and waiting jobs from view; places are still worked out from every visit. */
  filters: CardFilters;
  /** Technicians taken off the calendar with the picker. */
  hiddenTechnicianIds: ReadonlySet<string>;
  /** Drawn in half the page, beside the map: the Unassigned column starts folded. */
  compact: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<ScheduleAppointment | null>(null);
  const [creating, setCreating] = useState(startNew);
  /** The waiting job whose work order is open in the edit window, over the placement it was opened from. */
  const [editing, setEditing] = useState<ScheduleJob | null>(null);
  // Either window over the schedule takes the keys and clicks the calendar would otherwise act on.
  const overWindow = creating || editing !== null;
  /** Closes the new work order form; a `?new=1` link that opened it is dropped, so a reload does not open it again. */
  const closeNew = () => {
    setCreating(false);
    const url = new URL(window.location.href);
    if (!url.searchParams.has("new")) return;
    url.searchParams.delete("new");
    window.history.replaceState(null, "", url);
  };
  // The day on screen. The time axis covers only its shifts; placement times this day's stops first.
  const shown = useMemo(() => [date], [date]);
  const visibleTechnicians = technicians.filter(technician => !hiddenTechnicianIds.has(technician.id));
  const filtering = hasFilters(filters);
  const shows = (appointment: ScheduleAppointment) => !filtering
    || itemMatches(appointment, filters);
  const shownJobs = filtering ? jobs.filter(job => itemMatches({ ...job, status: null }, filters)) : jobs;
  const shiftHours = technicians.flatMap(technician => shown.flatMap(key => technician.days[key] ?? []).flatMap(day =>
    day.member && day.available && day.shiftStartMin != null && day.shiftEndMin != null ? [{ start: day.shiftStartMin, end: day.shiftEndMin }] : []));
  const timelineStart = shiftHours.length
    ? Math.floor(Math.min(...shiftHours.map(shift => shift.start)) / 60) * 60
    : 8 * 60;
  const timelineEnd = shiftHours.length
    ? Math.ceil(Math.max(...shiftHours.map(shift => shift.end)) / 60) * 60
    : 17 * 60;
  const byCell = useMemo(() => {
    const cells = new Map<string, ScheduleAppointment[]>();
    for (const appointment of appointments) {
      const key = `${appointment.technicianId}:${appointment.date}`;
      const entries = cells.get(key) ?? [];
      entries.push(appointment);
      cells.set(key, entries);
    }
    return cells;
  }, [appointments]);

  // The day view's drive times, asked again whenever the day's visits move.
  const driveVersion = useMemo(() => appointments.filter(item => item.date === date)
    .map(item => `${item.id}@${item.technicianId}@${item.plannedStart}@${item.plannedEnd}`).sort().join(","), [appointments, date]);
  const drive = useScheduleDrive(metroId, date, true, driveVersion);

  const [check, setCheck] = useState<MoveCheck | null>(null);
  const checkCount = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const recorded = useRef(0);

  const takes = useCallback((technicianId: string, date: string) => {
    const technician = technicians.find(item => item.id === technicianId);
    const day = technician?.days[date];
    return day !== undefined && day.member && day.available;
  }, [technicians]);

  /** When this page last changed the schedule itself, so its own change is not announced as someone else's. */
  const ownChange = useRef(Number.NEGATIVE_INFINITY);
  /** The form closed having changed the schedule's waiting jobs: they are read again, as this page's own change. */
  const taken = () => {
    closeNew();
    ownChange.current = performance.now();
    router.refresh();
  };
  /** The note in the corner after a save, and the undo it offers by its button and by Ctrl+Z. */
  const notice = useSaveNotice(metroId, useCallback(() => { ownChange.current = performance.now(); router.refresh(); }, [router]));
  /** The booking service's recommended times for the waiting job being placed; booking one opens its day. */
  const { offers: jobOffers, now: offersNow, open: openOffers, search: searchOffers, book: bookOffer, release: releaseOffers } =
    useJobOffers();
  const onSaved = (result: PlacementSaved, subject: PlacementSubject) => {
    // Placed by hand: the times the booking service held for it are given back.
    if (subject.kind === "job") releaseOffers();
    notice.saved(result, subject);
  };
  const { placement, start: startPlacement, prefetch, settle, refresh: refreshPlacement, choose, unchoose, drop, acknowledge, acknowledgeSameDay, cancel: cancelPlacement,
    save } = usePlacement(metroId, monday, shown, onSaved);
  const opened = useRef(false);
  // The metro's today: its places rank after every later day's, and saving one there needs the dispatcher's word.
  const today = todayInTz(timezone);

  /**
   * Starts placing a waiting job: the booking service's recommended times, and the places a drag onto a technician can
   * land, with nothing chosen until a time is booked or the job is dropped.
   */
  const placeJob = (subject: Extract<PlacementSubject, { kind: "job" }>) => {
    notice.dismiss();
    startPlacement(subject);
    openOffers(subject.id);
  };

  /**
   * A recommended time was booked: the placement closes, and the calendar opens the booked day with the visit on it.
   * A job just taken in by the new work order form is not in the list yet, so the form names its customer.
   */
  const afterBooking = ({ jobId, offer }: { jobId: string; offer: JobOffer }, customerName?: string) => {
    const name = customerName ?? jobs.find(item => item.id === jobId)?.customerName;
    const visit = name === undefined ? "The appointment" : `${name}'s appointment`;
    cancelPlacement();
    const day = localDate(offer.date).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    notice.announce(`${visit} has been booked for ${day}.`);
    if (offer.date !== date) goToDay(offer.date);
    else router.refresh();
  };

  // A "Place on calendar" link opens the page with that job being placed.
  useEffect(() => {
    if (opened.current || placeJobId === null) return;
    opened.current = true;
    const job = jobs.find(item => item.id === placeJobId);
    if (job?.located) {
      startPlacement({ kind: "job", id: job.id, label: `${job.customerName}, ${job.serviceName}`, customerName: job.customerName });
      openOffers(job.id);
    }
  }, [jobs, openOffers, placeJobId, startPlacement]);

  const subjectOf = useCallback((item: DragItem): PlacementSubject => item.kind === "job"
    ? { kind: "job", id: item.job.id, label: `${item.job.customerName}, ${item.job.serviceName}`, customerName: item.job.customerName }
    : { kind: "appointment", id: item.appointment.id, label: `${item.appointment.customerName}, ${item.appointment.serviceName}`,
      customerName: item.appointment.customerName }, []);

  /** Planned start minutes of the stops on screen, by appointment, for finding the gap under a drop. */
  const stopMinutes = useMemo(() => new Map(appointments.map(item => [item.id, minuteOfDay(item.plannedStart, timezone)])), [appointments, timezone]);

  /**
   * Where a drop lands in an answer: on a place window, that place, as a click on it picks it; elsewhere the gap and the
   * start nearest the pointer.
   */
  const landing = useCallback((answer: PlacementPreview["answer"], cell: DropCell) => {
    const named = cell.place === null ? undefined : placeNamed(answer, cell.place);
    return named ?? spotAt(answer, cell.technicianId, cell.date, cell.minute, id => stopMinutes.get(id), item => minuteOfDay(item.plannedStart, timezone));
  }, [stopMinutes, timezone]);

  /**
   * Whether the pointer is over the moved visit's old slot: its technician and day, between its booked start and end.
   * A drop there puts the visit back, letting go of any place picked, whatever start the answer offers in that gap. A
   * place window drawn beside the slot, in its own lane over the same minutes, is that place, never the old slot.
   */
  const overOldSlot = (cell: DropCell): ScheduleAppointment | null => {
    if (placement === null || placement.subject.kind !== "appointment" || cell.minute === null || cell.place !== null) return null;
    const id = placement.subject.id;
    const appointment = appointments.find(item => item.id === id);
    if (appointment === undefined || appointment.technicianId !== cell.technicianId || appointment.date !== cell.date) return null;
    const start = minuteOfDay(appointment.plannedStart, timezone), end = minuteOfDay(appointment.plannedEnd, timezone);
    return cell.minute >= start && cell.minute <= end ? appointment : null;
  };

  // Dragging and dropping is never refused: a place that cannot hold is explained and cannot be saved.
  const canDrop = useCallback((_item: DragItem, _cell: DropCell) => true, []);

  /** Asks whether the day still works with the move. A newer check replaces an older one still waiting. */
  const runCheck = useCallback((appointment: ScheduleAppointment, targetTechnicianId: string, started: number) => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const id = ++checkCount.current;
    const targetName = technicians.find(item => item.id === targetTechnicianId)?.name ?? targetTechnicianId;
    const base = { id, appointment, targetTechnicianId, targetName, started };
    setCheck({ ...base, state: "checking" });
    requestMoveCheck({ metroId, serviceDate: appointment.date, appointmentId: appointment.id, targetTechnicianId }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setCheck({ ...base, state: "done", result }); })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setCheck({ ...base, state: "error", message: error instanceof Error ? error.message : "The move could not be checked. Try again." });
      });
  }, [metroId, technicians]);

  const { drag, press, clickSuppressed } = useAppointmentDrag<DragItem>({
    canDrop,
    onStart: item => {
      notice.dismiss();
      startPlacement(subjectOf(item));
      if (item.kind === "job") openOffers(item.job.id);
      else releaseOffers();
    },
    // The preview is asked as the card is pressed; the click or drag the press becomes takes it over.
    onPress: item => prefetch(subjectOf(item)),
    onSettle: settle,
    // A drop before the answer arrives lands as soon as it does.
    onDrop: (_item, cell) => {
      if (overOldSlot(cell) !== null) { unchoose(); return; }
      drop(preview => landing(preview.answer, cell));
    },
  });

  // The timing ends once the answer is on screen: two animation frames after React commits it, the frame is painted.
  useEffect(() => {
    if (check === null || check.state === "checking" || recorded.current === check.id) return;
    recorded.current = check.id;
    const detail = { outcome: check.state === "done" ? check.result.outcome : "ERROR" as const,
      appointmentId: check.appointment.id, targetTechnicianId: check.targetTechnicianId };
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => recordMoveCheck(check.started, detail)); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [check]);

  useAbortOnUnmount(useCallback(() => inFlight.current?.abort(), []));

  // Another dispatcher, a booking or the overnight run changed the schedule: the page reloads its visits and asks the
  // open placement's places again. A drag or a save in progress is left alone; the next check finds the change again.
  const [updated, setUpdated] = useState(false);
  const busy = drag !== null || (placement !== null && placement.status === "ready" && placement.saving) || notice.undoing;
  useScheduleVersion(metroId, monday, version, () => {
    if (busy) return;
    router.refresh();
    refreshPlacement();
    if (performance.now() - ownChange.current < OWN_CHANGE_MS) return;
    setUpdated(true);
    setTimeout(() => setUpdated(false), UPDATED_SHOWN_MS);
  });

  const chosenVerdict = currentVerdict(placement);
  const saving = placement !== null && placement.status === "ready" && placement.saving;
  /** A moved visit's picked place is where it is booked (its own slot, picked from the sidebar): the same as none. */
  const pickedHome = (() => {
    if (placement === null || placement.status !== "ready" || placement.chosen === null || placement.chosen.plannedStart === null) return false;
    const { original } = placement.preview;
    return original !== null && chosenVerdict?.kind === "KEEPS_PROMISE" && chosenVerdict.samePlace
      && Date.parse(placement.chosen.plannedStart) === Date.parse(original.plannedStart);
  })();
  /**
   * A move with a new place picked holds the selection: no other visit or job can be picked up until the visit is put
   * back (a click on its old slot), saved or cancelled, so a picked place is never dropped by a stray click.
   */
  const holding = placement !== null && placement.subject.kind === "appointment" && placement.chosen !== null && !pickedHome;
  const holds = (id: string) => holding && placement?.subject.id !== id;

  const draggingId = drag === null ? null : drag.item.kind === "appointment" ? drag.item.appointment.id : null;
  const cardDrag: CardDrag = { press: (appointment, event) => { if (!holds(appointment.id)) press({ kind: "appointment", appointment }, event); },
    clickSuppressed, draggingId };
  const dropState = (technicianId: string, date: string): "none" | "valid" | "over" => {
    if (drag === null) return "none";
    if (drag.over?.technicianId === technicianId && drag.over.date === date) return "over";
    return takes(technicianId, date) ? "valid" : "none";
  };

  /**
   * Where a drop under the pointer would land: the gap and its nearest start, the drive there and on, and how it compares
   * with the recommendation, all from the answer already on the page, so moving the pointer asks for nothing. Before the
   * answer arrives the preview sits at the half hour under the pointer.
   */
  const hover: Hover | null = (() => {
    if (drag === null || drag.over === null || placement === null) return null;
    const over = drag.over;
    const who = technicians.find(item => item.id === over.technicianId)?.name ?? over.technicianId;
    const pointer = over.minute === null ? null : Math.round(over.minute / 30) * 30;
    const base = { technicianId: over.technicianId, date: over.date, who };
    // Over its old slot nothing is drawn: the slot itself, still selected, is where a drop puts the visit back.
    if (overOldSlot(over) !== null) return null;
    if (placement.status !== "ready") {
      const item = drag.item;
      const durationMinutes = item.kind === "job" ? item.job.durationMin
        : minuteOfDay(item.appointment.plannedEnd, timezone) - minuteOfDay(item.appointment.plannedStart, timezone);
      return { ...base, gapKey: null, startMinute: pointer, durationMinutes, kind: "LOADING", ok: true,
        detail: placement.status === "error" ? "Places could not be found" : "Finding places...", spot: null, plannedStart: null };
    }
    const { answer, original, job } = placement.preview;
    const landed = landing(answer, over);
    const found = findGap(answer, landed.spot);
    const key = spotKey(landed.spot);
    const label = found === undefined ? "Cannot be placed here" : gapLabel(found.gap, key, recommendation(answer, original, today));
    const decided = landed.plannedStart === null ? null : verdict(answer, original, landed.spot, landed.plannedStart);
    // Its own place, inside the promised window, puts the visit back as its old slot does, so nothing is drawn there either.
    if (decided?.kind === "KEEPS_PROMISE" && decided.samePlace) return null;
    const note = decided?.kind === "CHANGES_PROMISE" ? ", changes the promised window" : "";
    return { ...base, gapKey: found === undefined ? null : key, durationMinutes: job.durationMinutes,
      startMinute: landed.plannedStart === null ? pointer : minuteOfDay(landed.plannedStart, timezone),
      kind: decided?.kind ?? "CANNOT_HOLD", ok: decided !== null && decided.kind !== "CANNOT_HOLD",
      detail: landed.plannedStart === null ? `${label} here` : `${formatTime(landed.plannedStart, timezone)}: ${label}${note}`,
      spot: found === undefined || landed.plannedStart === null ? null : landed.spot,
      plannedStart: found === undefined ? null : landed.plannedStart };
  })();

  /**
   * The day's drive as it would be with the subject where it is previewed: under the pointer while dragging, otherwise
   * at the chosen place. Worked out from the one cached answer every time, so the subject can be moved again and again
   * until Save or Cancel without asking for anything. It gives the preview's own legs and the column heads' totals only:
   * until a place is picked nothing is previewed, and the visits on the grid always keep their booked drive.
   */
  const settledSpot = placement === null || placement.status !== "ready" ? null
    : placement.chosen !== null && placement.chosen.plannedStart !== null ? placement.chosen.spot : null;
  const previewSpot = placement === null || placement.status !== "ready" ? null : drag !== null ? hover?.spot ?? null : settledSpot;
  const drivePreview = previewSpot === null || drive.status !== "ready" || placement === null || placement.status !== "ready" ? null
    : previewDrives(drive.visits, drive.endpoints, placement.preview.answer, placement.preview.original, previewSpot);
  const shownDrives = drive.status !== "ready" ? undefined : drive.visits;

  /**
   * Every visit the chosen place would move, at the start the scheduler gave for the subject there: the later visits of
   * the day it joins start later, and the ones on the day it leaves close up. Also from the one cached answer. The visits
   * stay drawn at their booked times and say the new one on the card, so nothing slides into the subject's old slot; the
   * subject's own card stays there too, dimmed, since the preview stands for where it is going.
   */
  const settledStart = placement === null || placement.status !== "ready" ? null : placement.chosen?.plannedStart ?? null;
  const times = settledSpot === null || placement === null || placement.status !== "ready" ? null
    : previewTimes(placement.preview.answer, placement.preview.original, settledSpot, settledStart);
  const ifSaved = new Map<string, string>();
  if (times !== null && placement !== null)
    for (const item of appointments) {
      const moved = item.id === placement.subject.id ? undefined : times.get(item.id);
      if (moved !== undefined && Date.parse(moved.plannedStart) !== Date.parse(item.plannedStart)) ifSaved.set(item.id, moved.plannedStart);
    }
  // What is drawn: the filters hide visits from view only. The visit being placed stays, so its place can be seen.
  const drawn = (cells: Map<string, ScheduleAppointment[]>) => !filtering ? cells : new Map([...cells].map(([key, entries]) =>
    [key, entries.filter(item => shows(item) || item.id === placement?.subject.id)]));
  const drawnByCell = drawn(byCell);

  /**
   * The preview's own drive: in the day view, as the drive preview has it; otherwise straight from the gap's legs.
   * Null when the gap has no road route, so nothing is drawn that the answer does not give.
   */
  const ghostBands = (spot: Spot): GhostBands | null => {
    if (drivePreview !== null && drive.status === "ready") {
      if (drivePreview.placed === null) return null;
      const { before, after } = attachedDrive(drivePreview.placed, drive.drive.lunchOrder);
      return { before: before === null ? null : { minutes: before.minutes, label: driveLabel(before.minutes, { from: before.from }) },
        after: after === null ? null : { minutes: after.minutes, label: driveLabel(after.minutes, { to: after.to }) } };
    }
    if (placement === null || placement.status !== "ready") return null;
    const gap = findGap(placement.preview.answer, spot)?.gap;
    const toJob = gap?.toJob?.bufferedMinutes, fromJob = gap?.fromJob?.bufferedMinutes;
    return toJob === undefined || fromJob === undefined ? null
      : { before: { minutes: toJob, label: `${toJob} min there` }, after: { minutes: fromJob, label: `${fromJob} min on` } };
  };

  /** What picking the chosen place up again drags: the same appointment or job, so its answer is reused. */
  const subjectItem: DragItem | null = (() => {
    if (placement === null) return null;
    const { subject } = placement;
    if (subject.kind === "appointment") {
      const appointment = appointments.find(item => item.id === subject.id);
      return appointment === undefined ? null : { kind: "appointment", appointment };
    }
    const job = jobs.find(item => item.id === subject.id);
    return job === undefined ? null : { kind: "job", job };
  })();
  /**
   * The places drawn on the grid: the sidebar's best places, so the two always agree, which never include a moved
   * appointment's own spot. Each says how it compares with the best place.
   */
  const placeOptions = (() => {
    if (placement === null || placement.status !== "ready") return [];
    const { answer, original } = placement.preview;
    const best = recommendation(answer, original, today);
    return bestOptions(answer, original, 4, today).flatMap(option => {
      const gap = findGap(answer, option.spot)?.gap;
      if (gap === undefined) return [];
      const isBest = best !== null && best.key === option.key && Date.parse(best.firstStart.plannedStart) === Date.parse(option.start.plannedStart);
      return [{ option, isBest, drive: addedDriveText(gap), changesWindow: option.start.keepsWindow === false,
        label: isBest ? `Best, ${addedDriveText(gap)}` : best === null ? addedDriveText(gap) : relativeToBest(option.addedBufferedMinutes, best) }];
    });
  })();

  /**
   * A moved visit's picked place, as its foot on the calendar says it: the promise it breaks and today's route, each
   * with its tick, a place that cannot hold, and Save, under the same rule as the Enter key's. Null for a job, whose
   * pick and Save stay in the Unassigned column, and while nothing is picked.
   */
  const movePick: GhostPick | null = (() => {
    if (placement === null || placement.status !== "ready" || placement.subject.kind !== "appointment" || placement.chosen === null
      || chosenVerdict === null) return null;
    const chosen = placement.chosen;
    const onToday = chosen.spot.serviceDate === today;
    const gate = saveGate({ verdict: chosenVerdict, plannedStart: chosen.plannedStart, onToday, acknowledged: placement.acknowledged,
      sameDayAcknowledged: placement.sameDayAcknowledged, saving: placement.saving });
    const warnings: GhostPick["warnings"] = [];
    if (chosenVerdict.kind === "CHANGES_PROMISE") {
      const { previous } = chosenVerdict;
      const promised = `${formatTime(previous.window.start, timezone)} to ${formatTime(previous.window.end, timezone)}`;
      const day = previous.serviceDate === chosen.spot.serviceDate ? ""
        : `${localDate(previous.serviceDate).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}, `;
      warnings.push({ key: "promise", text: `Breaks the ${day}${promised} promise`, label: "I acknowledge",
        checked: placement.acknowledged, onCheck: acknowledge });
    }
    if (onToday && chosenVerdict.kind !== "CANNOT_HOLD") warnings.push({ key: "today", text: "Today's route is already out",
      label: "I will tell the technician", checked: placement.sameDayAcknowledged, onCheck: acknowledgeSameDay });
    return { warnings, problem: chosenVerdict.kind === "CANNOT_HOLD" ? chosenVerdict.reason : null, savable: gate.savable,
      byEnter: gate.byEnter, saving: placement.saving, error: placement.saveError, onSave: save };
  })();

  /** What the moved visit's own card says while its places are loading. */
  const subjectCaption = placement !== null && placement.subject.kind === "appointment" && placement.status === "loading" ? "Finding places..." : null;
  const openSubjectDetails = subjectItem?.kind === "appointment" ? () => { if (subjectItem.kind === "appointment") setSelected(subjectItem.appointment); } : null;

  /**
   * What a move says above the calendar, only when there is something to say: its places could not be found, it was
   * dropped where no start fits, nothing fits this week, the schedule changed under it, or the day's stops could not be
   * timed. A job says these in its column.
   */
  const moveStatus: { text: string; alert: boolean; notice: boolean } | null = (() => {
    if (placement === null || placement.subject.kind !== "appointment") return null;
    if (placement.status === "error") return { text: placement.message, alert: true, notice: false };
    if (placement.status !== "ready") return null;
    // A drop where no start fits draws no preview to hang its reason on, so the reason is said here.
    if (placement.chosen !== null && placement.chosen.plannedStart === null && chosenVerdict?.kind === "CANNOT_HOLD")
      return { text: `${chosenVerdict.reason} It can be dropped here, but not saved.`, alert: true, notice: false };
    if (placement.notice !== null) return { text: placement.notice, alert: false, notice: true };
    if (placement.timingError !== null) return { text: `This day's visits show their booked times: ${placement.timingError}`, alert: false, notice: false };
    if (placeOptions.length === 0 && placement.chosen === null)
      return { text: "Nothing fits this week without breaking an arrival window, a shift or the paid limit. Try another week.", alert: false, notice: false };
    return null;
  })();

  /** The places, the chosen start's preview and the subject for one technician-day, while something is being placed. */
  const overlay = (technicianId: string, date: string): CellOverlay | undefined => {
    if (placement === null) return undefined;
    const subjectId = placement.subject.kind === "appointment" ? placement.subject.id : null;
    const moving = subjectId !== null;
    const picked = settledSpot !== null;
    const shared = { moving, subjectId, picked, holding, caption: subjectCaption, onDetails: openSubjectDetails, onChoose: choose };
    const item = subjectItem;
    const colors = item === null ? null : item.kind === "appointment" ? item.appointment.serviceColor : item.job.serviceColor;
    // While dragging, the only preview is where a drop under the pointer would land, in the subject's reason code color
    // as a picked place is; one that cannot hold stays red.
    const hoverGhost = hover === null || hover.technicianId !== technicianId || hover.date !== date || hover.startMinute === null ? null
      : { startMinute: hover.startMinute, durationMinutes: hover.durationMinutes, label: placement.subject.label, kind: hover.kind, ok: hover.ok,
        bands: hover.spot === null ? null : ghostBands(hover.spot), hover: true, detail: hover.detail, onPress: null, colors, pick: null,
        place: hover.spot === null || hover.plannedStart === null ? null : placeKey(hover.spot, hover.plannedStart) };
    if (placement.status !== "ready") return { ...shared, windows: [], ghost: hoverGhost, colors };
    const { job } = placement.preview;
    const chosen = placement.chosen;
    // The picked place's preview stands in its window. While the preview is in hand the window is drawn again, so the
    // place it was picked from stays to drop back on until the move is saved or let go of.
    const isChosen = (spot: Spot, plannedStart: string) => drag === null && chosen !== null && chosen.plannedStart !== null
      && spotKey(chosen.spot) === spotKey(spot) && Date.parse(chosen.plannedStart) === Date.parse(plannedStart);
    const windows: PlaceWindow[] = placeOptions
      .filter(({ option }) => option.spot.technicianId === technicianId && option.spot.serviceDate === date && !isChosen(option.spot, option.start.plannedStart))
      .map(({ option, isBest, label, drive: added, changesWindow }) => ({ key: placeKey(option.spot, option.start.plannedStart), spot: option.spot,
        plannedStart: option.start.plannedStart, startMinute: minuteOfDay(option.start.plannedStart, timezone), durationMinutes: job.durationMinutes,
        time: formatTime(option.start.plannedStart, timezone), label, best: isBest, drive: added, changesWindow }));
    const here = chosen !== null && chosen.spot.technicianId === technicianId && chosen.spot.serviceDate === date;
    const ghost = drag !== null ? hoverGhost : !here || chosen.plannedStart === null ? null : { startMinute: minuteOfDay(chosen.plannedStart, timezone),
      durationMinutes: job.durationMinutes, label: placement.subject.label, kind: chosenVerdict?.kind ?? "CANNOT_HOLD",
      ok: chosenVerdict !== null && chosenVerdict.kind !== "CANNOT_HOLD", bands: ghostBands(chosen.spot), hover: false, detail: null,
      onPress: item === null ? null : (event: ReactPointerEvent) => press(item, event), colors, pick: movePick, place: null };
    return { ...shared, windows, ghost, colors };
  };

  /** Ends the placement: the subject's places and preview go, and every visit is drawn as booked. */
  const deselect = () => { releaseOffers(); cancelPlacement(); };
  /**
   * A click on empty calendar space lets go of the subject, but never of a place picked and not yet saved: a moved
   * visit is put back first, a job's pick is cancelled.
   */
  const placingAtFirstClick = useRef(false);
  const emptyClick = (detail: number) => {
    // Whether something was being placed when a run of clicks began: a double click then only lets go of it.
    if (detail <= 1) placingAtFirstClick.current = placement !== null;
    if (placement === null || (placement.chosen !== null && !pickedHome) || saving) return;
    deselect();
  };

  /** Opens the new work order form: from the title row, or a double click on open time. A moved visit's pick waits on it. */
  const openNew = () => {
    if (holding) return;
    if (placement !== null) deselect();
    notice.dismiss();
    setSelected(null);
    setCreating(true);
  };
  useNewWorkOrderOpener(openNew, holding);
  /**
   * A double click on open time opens an empty form, never prefilled with that technician or time: the booking service
   * finds the times. While anything is being placed it does nothing, so a click there still only lets go of it.
   */
  const emptyDoubleClick = () => {
    if (placingAtFirstClick.current || placement !== null || drag !== null || overWindow || selected !== null) return;
    openNew();
  };

  // Escape lets go of the subject at any time, picked place and all, unless a save is on its way or a dialog over the
  // schedule (the visit's details, the new or edit work order window) takes the key itself.
  const escapes = placement !== null && !saving && selected === null && !overWindow;
  useEffect(() => {
    if (!escapes) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      releaseOffers();
      cancelPlacement();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancelPlacement, escapes, releaseOffers]);

  // Enter saves the place picked for the subject, but only one that breaks no policy: a changed promise or a place on
  // today's route is saved by a click on Save after its box is ticked. Ctrl+Z (Cmd+Z) undoes the last save, after its
  // note has gone too, while nothing else is being placed. Neither key is taken from a text field or a dialog.
  // While a place is picked, Enter on the schedule is this shortcut's alone: one that may not save does nothing, rather
  // than clicking the focused card or place again and letting go of the pick.
  const enterHeld = placement !== null && placement.status === "ready" && placement.chosen !== null && drag === null
    && selected === null && !overWindow;
  const picked = placement !== null && placement.status === "ready" ? placement.chosen : null;
  const enterSaves = enterHeld && placement !== null && placement.status === "ready" && picked !== null && saveGate({ verdict: chosenVerdict,
    plannedStart: picked.plannedStart, onToday: picked.spot.serviceDate === today, acknowledged: placement.acknowledged,
    sameDayAcknowledged: placement.sameDayAcknowledged, saving: placement.saving }).byEnter;
  const undoesByKey = placement === null && drag === null && selected === null && !overWindow && notice.canUndo;
  const { undo: undoLastSave } = notice;
  useEffect(() => {
    if (!enterHeld && !undoesByKey) return;
    const onKey = (event: KeyboardEvent) => {
      const active = document.activeElement;
      const focus = focusKind(active instanceof HTMLElement ? active : null);
      if (enterHeld && enterConfirms(event, focus)) {
        // Taken before the focused place or card would be clicked again by the same key.
        event.preventDefault();
        if (enterSaves) save();
      } else if (undoesByKey && undoPressed(event, focus)) {
        event.preventDefault();
        undoLastSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enterHeld, enterSaves, save, undoLastSave, undoesByKey]);

  /**
   * A click on a visit starts moving it: one request for every place it could go this week, the same one a drag makes,
   * so the best places are listed at once. Nothing moves until a place is picked; its details are a click away.
   */
  const openAppointment = (appointment: ScheduleAppointment) => {
    // The moved visit's old slot puts it back there, letting go of the place picked; nothing else is asked.
    if (placement !== null && placement.subject.id === appointment.id && placement.chosen !== null) {
      if (!saving) unchoose();
      return;
    }
    if (holds(appointment.id)) return;
    notice.dismiss();
    releaseOffers();
    startPlacement({ kind: "appointment", id: appointment.id, label: `${appointment.customerName}, ${appointment.serviceName}`,
      customerName: appointment.customerName });
  };

  /** Opens another day in the same view, for a place picked on a day that is not on screen. */
  function goToDay(nextDate: string) {
    router.push(scheduleHref({ metroId, view: compact ? "dual" : "day", date: nextDate }));
  }

  return (
    <div className={styles.wrap} data-dragging={drag !== null ? "true" : undefined}>
      {check !== null && <MoveCheckBanner check={check} onDismiss={() => { inFlight.current?.abort(); setCheck(null); }} />}
      {updated && <p className={styles.subtle} role="status" data-schedule-updated="true">The schedule was updated.</p>}
      {moveStatus !== null && <p className={styles.subtle} role={moveStatus.alert ? "alert" : "status"} data-move-status
        data-placement-notice={moveStatus.notice ? "true" : undefined}>{moveStatus.text}</p>}
      {technicians.length > 0 && <DriveNotice drive={drive} technicians={technicians} />}

      <div className={styles.scheduleBody}>
      <PlacementPanel jobs={shownJobs} waitingCount={jobs.length} view={compact ? "dual" : "day"} placement={placement?.subject.kind === "job" ? placement : null} timezone={timezone}
        onPlaceJob={subject => { if (subject.kind === "job" && !holding) placeJob(subject); }}
        onPressJob={(job, event) => { if (!holding) press({ kind: "job", job }, event); }} clickSuppressed={clickSuppressed}
        onChoose={(spot, plannedStart) => {
          choose(spot, plannedStart);
          // A fit on another day of the week opens that day.
          if (spot.serviceDate !== date) goToDay(spot.serviceDate);
        }}
        onAcknowledgeSameDay={acknowledgeSameDay} onSave={save} onCancel={deselect}
        placingJob={placement?.subject.kind === "job" ? jobs.find(job => job.id === placement.subject.id) ?? null : null}
        onEditWorkOrder={setEditing}
        offers={jobOffers} offersNow={offersNow} onBookOffer={offerId => { void bookOffer(offerId).then(booked => { if (booked === null) return; ownChange.current = performance.now(); afterBooking(booked); }); }} onSearchOffers={searchOffers} />
      <div className={styles.scheduleMain}>
      {technicians.length === 0 ? (
        <div className={styles.empty}>No active technicians are configured.</div>
      ) : (
        <>
          <DayGrid date={date} technicians={visibleTechnicians} byCell={drawnByCell} absences={absences} timelineStart={timelineStart}
            timelineEnd={timelineEnd} timezone={timezone} onSelect={openAppointment} drag={cardDrag} dropState={dropState} overlay={overlay} drive={drive} visitDrives={shownDrives} ifSaved={ifSaved} onEmptyClick={emptyClick}
            onEmptyDoubleClick={emptyDoubleClick} />
          <div className={styles.agenda} aria-label="Daily schedule agenda">
            {shown.map((day) => {
              const entries = visibleTechnicians.flatMap(
                (technician) => drawnByCell.get(`${technician.id}:${day}`) ?? []
              );
              const dayAbsences = absences.filter((absence) => absence.date === day && visibleTechnicians.some((tech) => tech.id === absence.technicianId && scheduleDay(tech, day).member));
              return (
                <section className={styles.agendaDay} key={day}>
                  <h2>{localDate(day).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</h2>
                  {dayAbsences.map((absence) => <div key={`${absence.technicianId}-${absence.startMin}`} className={styles.subtle}>
                    {technicians.find((tech) => tech.id === absence.technicianId)?.name}: approved time off {formatMinuteOfDay(absence.startMin)} to {formatMinuteOfDay(absence.endMin)}. Working intervals are split around this block.
                  </div>)}
                  {entries.length === 0 ? (
                    <div className={styles.subtle}>{visibleTechnicians.every(technician => !scheduleDay(technician, day).member) ? "No technicians assigned to this metro." : visibleTechnicians.every(technician => !scheduleDay(technician, day).available) ? "Off shift." : "No visits scheduled."}</div>
                  ) : (
                    entries.map((appointment) => (
                      <AppointmentCard
                        key={appointment.id}
                        appointment={appointment}
                        timezone={timezone}
                        onSelect={setSelected}
                      />
                    ))
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
      </div>
      </div>
      <SaveToast toast={notice.toast} undoable={notice.toastUndoable} undoing={notice.undoing} onUndo={notice.undo} onClose={notice.dismiss} />
      {editing !== null && <EditWorkOrderDialog job={editing} services={services} onClose={() => setEditing(null)}
        onSaved={timingChanged => {
          const jobId = editing.id;
          setEditing(null);
          ownChange.current = performance.now();
          router.refresh();
          refreshPlacement();
          // New codes or a new time change how long the visit is, so the times held for the old length are found again.
          if (timingChanged && jobOffers !== null && jobOffers.jobId === jobId) searchOffers(jobId);
        }} />}
      {creating && <NewWorkOrderDialog services={services} accountsAvailable={accountsAvailable} timezone={timezone}
        offers={jobOffers} offersNow={offersNow} onSearch={searchOffers} onBook={bookOffer} onRelease={releaseOffers} onClose={closeNew}
        onFollowUp={customerName => { taken(); notice.announce(`${customerName}'s work order has been sent to follow-up.`); }}
        onBooked={(saved, offer) => { closeNew(); ownChange.current = performance.now(); afterBooking({ jobId: saved.jobId, offer }, saved.customerName); }}
        onPlaceMyself={saved => {
          // The job goes to the Unassigned column to be placed as any waiting job is, with the times the form holds.
          taken();
          placeJob({ kind: "job", id: saved.jobId, label: saved.label, customerName: saved.customerName });
        }}
        onKept={(saved: SavedWorkOrder) => { taken(); notice.announce(`${saved.customerName}'s work order is waiting in Unassigned.`); }}
        onDiscarded={(saved: SavedWorkOrder) => { taken(); notice.announce(`${saved.customerName}'s work order was discarded.`); }} />}
      {selected && (
        <AppointmentPanel
          appointment={appointments.find(item => item.id === selected.id) ?? selected}
          timezone={timezone}
          onClose={() => setSelected(null)}
          onDeleted={() => {
            setSelected(null);
            router.refresh();
          }}
          onWorkOrderSaved={() => { ownChange.current = performance.now(); router.refresh(); }}
          moveTargets={technicians.filter(item => item.id !== selected.technicianId && takes(item.id, selected.date))
            .map(item => ({ id: item.id, name: item.name }))}
          onCheckMove={(targetTechnicianId) => {
            const appointment = selected;
            setSelected(null);
            runCheck(appointment, targetTechnicianId, moveCheckStart());
          }}
        />
      )}
      {drag !== null && <HandCard item={drag.item} x={drag.x} y={drag.y} grip={drag.grip} />}
    </div>
  );
}

/**
 * The card in the user's hand while it is dragged: small, with the customer and how long the visit takes, so the places
 * under it stay in view; the place under the pointer says where a drop would land. It takes no pointer events, so the
 * cell under it is found.
 */
function HandCard({ item, x, y, grip }: { item: DragItem; x: number; y: number; grip: Grip | null }) {
  const width = HAND_CARD_PX;
  // Held near where it was picked up, but never so far off that it hides the place under the pointer.
  const left = x - Math.min(grip?.dx ?? 12, 16);
  const top = y - Math.min(grip?.dy ?? 12, 16);
  const colors = item.kind === "appointment" ? item.appointment.serviceColor : item.job.serviceColor;
  const minutes = item.kind === "appointment"
    ? Math.round((Date.parse(item.appointment.plannedEnd) - Date.parse(item.appointment.plannedStart)) / 60000) : item.job.durationMin;
  const style: CSSProperties = { left, top, width, borderColor: colors.border, borderLeftColor: colors.color, background: colors.tint, color: colors.text };
  return (
    <div className={styles.handCard} style={style} aria-hidden="true" data-hand-card>
      <span className={styles.cardCustomer}>{item.kind === "appointment" ? item.appointment.customerName : item.job.customerName}</span>
      <span className={styles.cardService}>{minutes} min</span>
    </div>
  );
}

/** The width of the card in the user's hand. */
const HAND_CARD_PX = 132;

/** Says when the day's drive times are still loading, could not be loaded, or are missing for a technician. */
function DriveNotice({ drive, technicians }: { drive: DriveState; technicians: ScheduleTechnician[] }) {
  if (drive.status === "loading") return <p className={styles.driveNotice} role="status">Loading drive times...</p>;
  if (drive.status === "error")
    return <p className={styles.driveNotice} role="status" data-drive-unavailable="true">Drive times are unavailable: {drive.message} Visits are shown without them.</p>;
  if (drive.status !== "ready" || drive.drive.skipped.length === 0) return null;
  return <p className={styles.driveNotice} role="status">
    {drive.drive.skipped.map(day => `Drive times for ${technicians.find(item => item.id === day.technicianId)?.name ?? day.technicianId} could not be worked out: ${day.message}`).join(" ")}
  </p>;
}

type MoveCheck = { id: number; appointment: ScheduleAppointment; targetTechnicianId: string; targetName: string; started: number }
  & ({ state: "checking" } | { state: "done"; result: MoveCheckResult } | { state: "error"; message: string });

const OUTCOME_LABEL: Record<MoveCheckResult["outcome"], string> = { FEASIBLE: "Feasible", NOT_FEASIBLE: "Not feasible", NOT_CHECKED: "Not checked" };

/** The answer to the last move check. The card stays where it was: a check never saves the move. */
function MoveCheckBanner({ check, onDismiss }: { check: MoveCheck; onDismiss: () => void }) {
  const who = `${check.appointment.customerName} on ${check.targetName}'s route`;
  const outcomeClass = check.state === "done"
    ? check.result.outcome === "FEASIBLE" ? styles.moveFeasible : styles.moveNotFeasible
    : check.state === "error" ? styles.moveNotFeasible : "";
  return (
    <div className={`${styles.moveBanner} ${outcomeClass}`} data-move-check={check.state === "done" ? check.result.outcome : check.state.toUpperCase()}
      role={check.state === "error" ? "alert" : "status"} aria-live="polite">
      <span>
        {check.state === "checking" && `Checking ${who}...`}
        {check.state === "done" && `${OUTCOME_LABEL[check.result.outcome]}: ${who}. ${check.result.message} Nothing was saved.`}
        {check.state === "error" && `Could not check ${who}: ${check.message}`}
      </span>
      <button className={styles.button} type="button" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
