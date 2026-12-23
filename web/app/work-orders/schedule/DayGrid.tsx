"use client";

import { Fragment, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { TriangleAlert, Utensils } from "lucide-react";
import { CARD_INSET_PX, dayFillsSpace, DEFAULT_HOUR_PX, fittedHourPx, minCardPx } from "@/lib/calendarFitCore";
import type { ServiceColor } from "@/lib/categoryColors";
import { UNHELD_REASON_TEXT, type LunchOrder, type UnheldReason } from "@/lib/lunchBreak";
import { msToNextMinute, nowMinute } from "@/lib/nowLineCore";
import type { Spot } from "@/lib/placementRules";
import { shownMinutes } from "@/lib/reasonCodesCore";
import { attachedDrive, driveLabel, lunchSplit, type LunchSplit, type VisitDrive } from "@/lib/scheduleDrive";
import { laneLayout, type LaneItem, type LanePlace } from "@/lib/scheduleLanes";
import { hourMarks } from "@/lib/timeAxisCore";
import { AppointmentCard, laneData, laneStyle, type CardEmphasis, type CardStand, type DriveBand } from "./AppointmentCard";
import { TechnicianHead } from "./CalendarParts";
import { formatMinuteOfDay, formatTime, minuteOfDay, scheduleDay } from "./calendarDay";
import type { ScheduleAbsence, ScheduleAppointment, ScheduleJob, ScheduleTechnician } from "./types";
import type { Grip } from "./useAppointmentDrag";
import type { DriveState } from "./useScheduleDrive";
import styles from "./calendar.module.css";

/*
 * One day of the schedule as every page that books on it draws it: the Schedule itself, and the window that adds a work
 * order from a customer's page. What is drawn over the visits while something is being placed comes from
 * usePlacementOverlay.ts.
 */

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
  /** Null where the visits are only looked at. */
  onSelect: ((appointment: ScheduleAppointment) => void) | null;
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
  // A visit booked with its customer is read out from its place, so it has the column's width, over the drives beside it.
  // It shares the column only with a visit booked at the same time, which it must not hide.
  const ghostVisit = ghost === null ? null : { top: px(ghost.startMinute), bottom: px(ghost.startMinute + ghost.durationMinutes) };
  const ghostWide = overlay?.forCustomer === true && ghost !== null && !ghost.hover && ghostVisit !== null && !cards.some(({ timelineStyle, bodyPx, block }) => {
    const top = timelineStyle.top + (block?.before?.px ?? 0);
    return top < ghostVisit.bottom && top + bodyPx > ghostVisit.top;
  });
  // While places are shown, what overlaps shares the column in lanes, calendar style; otherwise every shape is full width.
  const lanes = windowBoxes.length === 0 && (ghostBox === null || ghost?.hover !== false) ? new Map<string, LanePlace>() : laneLayout([
    ...cards.map(({ appointment, timelineStyle }): LaneItem => ({ id: appointment.id, top: timelineStyle.top, bottom: timelineStyle.top + timelineStyle.height })),
    ...windowBoxes.map(({ window, top, height }): LaneItem => ({ id: `window:${window.key}`, top, bottom: top + height })),
    ...(ghostBox === null || ghost?.hover !== false || ghostWide ? [] : [{ id: GHOST_ID, top: ghostBox.top, bottom: ghostBox.bottom }]),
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
        Time Off {formatMinuteOfDay(absence.startMin)} to {formatMinuteOfDay(absence.endMin)}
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
          {/* A drive on the far side of the lunch stands apart from its visit, and dims with it. */}
          {detached !== null && <span className={`${styles.detachedDrive} ${emphasisOf(appointment.id).emphasis === "dimmed" ? styles.dimmedCard ?? "" : ""}`} data-drive={detached.edge} data-drive-detached={appointment.id}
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
        // A move's window says its time, Best on the best one, and the drive it adds; so does one offered to a customer, with
        // the arrival it promises. A job's on the Schedule says its drive against the best.
        if (overlay?.moving === true || window.arrival !== null) return (
          <button key={window.key} type="button" data-place-window={window.key} data-place-best={window.best ? "true" : undefined}
            data-place-changes={window.changesWindow ? "true" : undefined}
            className={`${styles.placeWindow} ${styles.placeWindowStack} ${window.best ? styles.placeWindowBest : ""} ${window.changesWindow ? styles.placeWindowChanges : ""}`}
            {...laneData(lane)} style={{ top, height, ...laneStyle(lane), ...windowTint }} onClick={() => overlay?.onChoose(window.spot, window.plannedStart)}
            title={[window.time, window.arrival, window.drive].filter(Boolean).join(", ")} aria-label={`${window.time}, ${window.best ? "best, " : ""}${window.arrival === null ? "" : `${window.arrival}, `}${window.drive}${window.changesWindow ? ", changes the window" : ""}, on ${technician.name}'s route`}>
            <span className={styles.placeWindowLine}>
              <span className={styles.placeWindowTime}>{window.time}</span>{window.best && <> <span className={styles.placeWindowTag}>Best</span></>}
            </span>{" "}
            {window.arrival !== null && <><span>{window.arrival}</span>{" "}</>}
            <span>{window.drive}</span>
            {window.changesWindow && <> <span className={styles.placeWindowNote}>Changes the Window</span></>}
          </button>
        );
        return (
          <button key={window.key} type="button" data-place-window={window.key} data-place-best={window.best ? "true" : undefined}
            className={`${styles.placeWindow} ${window.best ? styles.placeWindowBest : ""}`} {...laneData(lane)}
            style={{ top, height, ...laneStyle(lane), ...windowTint }} onClick={() => overlay?.onChoose(window.spot, window.plannedStart)}
            title={`${window.time} ${window.label}`} aria-label={`${window.time}, ${window.label}, on ${technician.name}'s route`}>
            <span className={styles.placeWindowTime}>{window.time}</span> {window.label}
          </button>
        );
      })}
      {overlay != null && overlay.refused !== null && (() => {
        // Whole on the day, where the visit was let go of; the window's message says why it went back.
        const { startMinute, durationMinutes } = overlay.refused;
        const start = Math.max(timelineStart, Math.min(startMinute, timelineEnd - durationMinutes));
        return <div className={styles.refusedDrop} data-refused-drop aria-hidden="true"
          style={{ top: px(start), height: Math.max(minCardPx(hourPx), px(Math.min(start + durationMinutes, timelineEnd)) - px(start)) }}>Can&apos;t Go Here</div>;
      })()}
      {overlay?.ghost != null && ghostBox !== null && (() => {
        const ghost = overlay.ghost;
        const kinds = ghost.hover ? { "data-hover-ghost": ghost.kind } : { "data-placement-ghost": ghost.kind };
        // A picked place is drawn in the subject's service color, as it would be booked; one that cannot hold stays red.
        const service = ghost.colors !== null && ghost.ok ? ghost.colors : null;
        const classes = `${styles.placementGhost} ${ghost.hover ? styles.hoverGhost : ""} ${ghost.ok ? "" : styles.placementGhostProblem} ${ghost.onPress === null ? "" : styles.ghostMovable} ${service === null ? "" : styles.ghostService} ${ghost.visit === null ? "" : styles.ghostVisit}`;
        const tint: Partial<Record<"--svc" | "--svc-tint" | "--svc-text" | "--svc-drive", string>> = service === null ? {}
          : { "--svc": service.color, "--svc-tint": service.tint, "--svc-text": service.text, "--svc-drive": service.drive };
        const says = ghost.visit !== null ? <>
          <span className={styles.cardTime}>{ghost.visit.time}</span><span className={styles.cardCustomer}>{ghost.visit.customer}</span><span className={styles.cardService}>{ghost.visit.service}</span>
        </> : <>{ghost.detail !== null && <span className={styles.ghostDetail}>{ghost.detail}</span>}{ghost.label}</>;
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
            {says}
          </div>
          {inside}
          {foot}
        </>);
        // With its road legs, the preview is drawn like a booked visit: the visit with the legs the lunch order draws with it.
        const { top, bottom } = ghostBox;
        // As the visit it will be, it says its drives as the booked visits around it do: the minutes, and the rest on hover.
        const driveOf = (band: NonNullable<GhostBands["before"]>) => <span className={styles.driveLabel} title={ghost.visit === null ? undefined : band.label}>{ghost.visit === null ? band.label : `${band.minutes} min`}</span>;
        const visitTop = px(ghost.startMinute), visitBottom = px(ghost.startMinute + ghost.durationMinutes);
        return (<>
          <div className={`${classes} ${styles.ghostBlock}`} {...kinds} {...grab} {...laneData(lane)}
            style={{ top, height: Math.max(bottom - top, 0), ...laneStyle(lane), ...tint }}>
            {bands.before !== null && <span className={styles.ghostDrive} style={{ height: Math.max(0, visitTop - top) }} data-drive="before">
              {driveOf(bands.before)}
            </span>}
            <span className={styles.ghostBody}>{says}</span>
            {bands.after !== null && <span className={styles.ghostDrive} style={{ height: Math.max(0, bottom - visitBottom) }} data-drive="after">
              {driveOf(bands.after)}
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
export interface GhostPick {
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
export interface PlaceWindow {
  key: string; spot: Spot; plannedStart: string; startMinute: number; durationMinutes: number;
  /** The start as the window says it, and how it compares with the best place ("Best, +9 min", "+5 min vs best"). */
  time: string; label: string; best: boolean;
  /** "Arrival 12 to 4 PM", where a visit is booked with its customer; null on the Schedule, which says `label` instead. */
  arrival: string | null;
  /** The drive the place adds ("+9 min drive"), and whether its start leaves the promised window: what a move's window says. */
  drive: string; changesWindow: boolean;
}
export interface CellOverlay {
  /**
   * The best places on this technician-day, less the one picked while its preview stands in it. While the preview is in
   * hand, the one picked is drawn too, so the place it came from stays until the move is saved or let go of.
   */
  windows: PlaceWindow[];
  /** Whether a visit is being moved: its windows, its picked place's Save and its warnings are drawn here, not in the sidebar. */
  moving: boolean;
  /** Whether a visit is being booked with its customer: a picked place is drawn as the visit it will be, across its column. */
  forCustomer: boolean;
  /** Where a visit booked with its customer was just let go of and went back from, since nothing holds there; null otherwise. */
  refused: { startMinute: number; durationMinutes: number } | null;
  /**
   * The chosen start's preview, or while dragging, where a drop under the pointer would land (`hover`, with `detail`
   * saying the start and the drive). `bands` are the drive in and on the lunch order draws with it, null with no road route;
   * `onPress` picks the chosen place up again.
   */
  ghost: { startMinute: number; durationMinutes: number; label: string; kind: string; ok: boolean; bands: GhostBands | null;
    hover: boolean; detail: string | null;
    /** What the picked place says as the visit it will be; null draws it as a preview named by its `label`. */
    visit: { time: string; customer: string; service: string } | null;
    onPress: ((event: ReactPointerEvent) => void) | null;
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

export type CardDrag = { press: (appointment: ScheduleAppointment, event: ReactPointerEvent) => void; clickSuppressed: () => boolean; draggingId: string | null };

/** The drive drawn on a preview: in (only when it is first of its stretch) and on, each with its label. */
export interface GhostBands { before: { minutes: number; label: string } | null; after: { minutes: number; label: string } | null }

/** The parts of a waiting job its card in the hand and its places are drawn from. */
export type DragJob = Pick<ScheduleJob, "id" | "customerName" | "serviceName" | "serviceColor" | "durationMin" | "shownMin">;

/** What a drag carries: an appointment to move, or a job waiting for the calendar. */
export type DragItem = { kind: "appointment"; appointment: ScheduleAppointment } | { kind: "job"; job: DragJob };

/**
 * Whether a technician works this day in this metro, which the column header shows by its shade alone: the column says
 * why not ("Assigned to another metro", or "No service").
 */
function worksOn(technician: ScheduleTechnician, date: string): boolean {
  const day = scheduleDay(technician, date);
  return day.member && day.available && day.shiftStartMin != null && day.shiftEndMin != null;
}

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

/**
 * One day with a column per technician and one time axis down the left, so appointments at the same time line up
 * across technicians. A technician who is off keeps a muted column, so columns do not shift from day to day.
 */
export function DayGrid({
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
  minColumnPx = 0,
}: {
  date: string;
  technicians: ScheduleTechnician[];
  byCell: Map<string, ScheduleAppointment[]>;
  absences: ScheduleAbsence[];
  timelineStart: number;
  timelineEnd: number;
  timezone: string;
  /** Null where the visits are only looked at. */
  onSelect: ((appointment: ScheduleAppointment) => void) | null;
  drag: CardDrag;
  dropState: (technicianId: string, date: string) => "none" | "valid" | "over";
  overlay: (technicianId: string, date: string) => CellOverlay | undefined;
  drive: DriveState;
  /** The drive around each visit as drawn, with any placement preview applied. */
  visitDrives: Map<string, VisitDrive> | undefined;
  /** The start the picked place would give each visit it moves, shown on the card at its booked time. */
  ifSaved: ReadonlyMap<string, string>;
  /** A click on a technician's timeline that lands on no visit, place, preview or control; `detail` counts the clicks in a row. */
  onEmptyClick?: (detail: number) => void;
  /** A double click on open time in a technician's column. */
  onEmptyDoubleClick?: () => void;
  /** The narrowest a technician's column gets, in pixels: with more technicians than fit, the grid then scrolls sideways. */
  minColumnPx?: number;
}) {
  const hours = Array.from({ length: Math.max(1, (timelineEnd - timelineStart) / 60) }, (_, index) => timelineStart + index * 60);
  // Every technician's column fits the width, sharing it evenly, so none is cut off at the edge (unless `minColumnPx`
  // holds them wider); narrow cards drop the pin before the ZIP and cut their lines short (calendar.module.css).
  const columns: CSSProperties = { gridTemplateColumns: `58px repeat(${Math.max(1, technicians.length)}, minmax(${minColumnPx}px, 1fr))` };
  // The hour height that fits the whole day in the space the page gives the grid, measured before paint and on resize.
  const [hourPx, setHourPx] = useState(DEFAULT_HOUR_PX);
  // False until the grid has measured itself, which happens only in the browser once hydrated: until then the server's
  // layout at the default hour shows, its visits are not yet where they will settle, and the grid takes no press
  // (calendar.module.css).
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
        onEmptyClick?.(event.detail);
      }} onDoubleClick={event => {
        // Only open time in a technician's column: not the heads, the hours or anything that acts.
        const target = event.target;
        if (!(target instanceof Element) || target.closest(ACTS) !== null || target.closest("[data-drop-technician]") === null) return;
        onEmptyDoubleClick?.();
      }}>
      {/* The corner over the time axis is left blank: the hour labels say what the axis is. */}
      <div ref={cornerRef} className={styles.dayCorner} aria-hidden="true" data-day-corner />
      {technicians.map((technician, index) => {
        // A day that does not hold at its planned starts is named in the header too, which visits never cover.
        const unheld = drive.status === "ready" ? drive.drive.technicians.find(item => item.technicianId === technician.id)?.unheld ?? null : null;
        return (
          <TechnicianHead key={`${technician.id}-header`} id={technician.id} technician={technician} closed={!worksOn(technician, date)} last={index === technicians.length - 1}>
            {/* The band in the column marks where. */}
            {unheld !== null && <span className={styles.techUnheld} data-technician-unheld={unheld.reason} role="img"
              aria-label={UNHELD_REASON_TEXT[unheld.reason]} title={UNHELD_REASON_TEXT[unheld.reason]}>
              <TriangleAlert size={11} strokeWidth={2.5} aria-hidden="true" /></span>}
          </TechnicianHead>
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

/**
 * The card in the user's hand while it is dragged: small, with the customer and the time allotted, so the places
 * under it stay in view; the place under the pointer says where a drop would land. It takes no pointer events, so the
 * cell under it is found.
 */
export function HandCard({ item, x, y, grip }: { item: DragItem; x: number; y: number; grip: Grip | null }) {
  const width = HAND_CARD_PX;
  // Held near where it was picked up, but never so far off that it hides the place under the pointer.
  const left = x - Math.min(grip?.dx ?? 12, 16);
  const top = y - Math.min(grip?.dy ?? 12, 16);
  const colors = item.kind === "appointment" ? item.appointment.serviceColor : item.job.serviceColor;
  const minutes = item.kind === "appointment" ? shownMinutes(item.appointment.workOrder) : item.job.shownMin;
  const style: CSSProperties & Record<"--svc", string> = { left, top, width, "--svc": colors.color, color: colors.text };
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
export function DriveNotice({ drive, technicians }: { drive: DriveState; technicians: ScheduleTechnician[] }) {
  // Loading says nothing: the cards fill in their drive times when they arrive.
  if (drive.status === "loading") return null;
  if (drive.status === "error")
    return <p className={styles.calendarNote} role="status" data-drive-unavailable="true">Drive times are unavailable: {drive.message} Visits are shown without them.</p>;
  if (drive.status !== "ready" || drive.drive.skipped.length === 0) return null;
  return <p className={styles.calendarNote} role="status">
    {drive.drive.skipped.map(day => `Drive times for ${technicians.find(item => item.id === day.technicianId)?.name ?? day.technicianId} could not be worked out: ${day.message}`).join(" ")}
  </p>;
}
