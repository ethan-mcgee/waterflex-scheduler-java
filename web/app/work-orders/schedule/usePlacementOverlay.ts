"use client";

import { useCallback, useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { PlacementPreview } from "@/lib/contracts";
import { arrivalText, formatTimeRange, todayInTz } from "@/lib/date";
import type { InsertionGap } from "@/lib/insertionContract";
import { bestOptions, findGap, placeKey, placeNamed, previewTimes, recommendation, relativeToBest, saveGate, spotAt, spotKey, verdict, type Fit, type Spot } from "@/lib/placementRules";
import { attachedDrive, driveLabel, previewDrives } from "@/lib/scheduleDrive";
import { formatTime, localDate, minuteOfDay } from "./calendarDay";
import type { CardDrag, CellOverlay, DragItem, GhostBands, GhostPick, PlaceWindow } from "./DayGrid";
import { addedDriveText, currentVerdict } from "./PlacementPanel";
import type { ScheduleAppointment, ScheduleTechnician } from "./types";
import { useAppointmentDrag, type DropCell } from "./useAppointmentDrag";
import type { Chosen, PlacementSubject, usePlacement } from "./usePlacement";
import type { DriveState } from "./useScheduleDrive";

/** What a gap says against the recommendation; a gap with no road route or no start says so instead. */
function gapLabel(gap: InsertionGap, key: string, best: Fit | null): string {
  if (gap.addedBufferedMinutes === undefined) return addedDriveText(gap);
  if (gap.starts.length === 0) return "No start fits";
  if (best !== null && best.key === key) return `Best, ${addedDriveText(gap)}`;
  return best === null ? addedDriveText(gap) : relativeToBest(gap.addedBufferedMinutes, best);
}

/** Where a drop under the pointer would land, for the preview drawn while dragging. */
interface Hover {
  technicianId: string; date: string; who: string; gapKey: string | null; startMinute: number | null; durationMinutes: number;
  kind: string; ok: boolean; detail: string;
  /** The gap and start a drop would take, when a start fits there. */
  spot: Spot | null;
  plannedStart: string | null;
}

// Any cell takes a drop: a place that cannot hold is explained and cannot be saved. Where a visit is booked with its
// customer the drop goes back instead, and says why (`RefusedDrop`).
const canDrop = () => true;

/** A drop that went back because nothing holds there: where it was let go of, and why. */
export interface RefusedDrop {
  technicianId: string; date: string;
  /** Null when the cell could not say what time the pointer was at. */
  startMinute: number | null;
  durationMinutes: number; reason: string;
  /** The place it went back to; null when none was picked yet. */
  kept: Chosen | null;
}

/** How long a drop that went back is shown and explained. The next pick or drag ends it sooner. */
const REFUSED_MS = 8_000;

/**
 * What the calendar draws over its visits while a job is placed or a visit is moved, and the drag that does it: the
 * places to choose from, where a drop under the pointer would land, the picked place with its drive, and the times it
 * would give the other visits. All of it is worked out from the placement's one answer, so nothing is asked as the
 * pointer moves. The Schedule and the window that adds a work order from a customer's page both draw from here.
 */
export function usePlacementOverlay({ places, technicians, appointments, timezone, drive, subjectItem, subjectOf, onStart, onDetails, forCustomer = null }: {
  places: ReturnType<typeof usePlacement>;
  technicians: readonly ScheduleTechnician[];
  /** The visits on the page, at their booked times. */
  appointments: readonly ScheduleAppointment[];
  timezone: string;
  /** The drive of the day on screen. */
  drive: DriveState;
  /** What picking the chosen place up again drags: the same appointment or job, so its answer is reused. */
  subjectItem: DragItem | null;
  subjectOf: (item: DragItem) => PlacementSubject;
  /** Runs as a press becomes a drag, before the item's placement starts. */
  onStart?: (item: DragItem) => void;
  /** Opens the moved visit's details, from a button on its card; null when there is none to open. */
  onDetails: (() => void) | null;
  /**
   * Set where a visit is booked with its customer, null on the Schedule itself. Nothing is offered before `earliest`;
   * every place says the arrival window it promises and the drive it adds, the best like the others; the one picked is
   * drawn as the visit it will be; and a drop where nothing holds goes back to the place picked before.
   */
  forCustomer?: { earliest: string } | null;
}) {
  const { placement, choose, unchoose } = places;
  const [lastRefused, setLastRefused] = useState<RefusedDrop | null>(null);
  useEffect(() => {
    if (lastRefused === null) return;
    const timer = setTimeout(() => setLastRefused(null), REFUSED_MS);
    return () => clearTimeout(timer);
  }, [lastRefused]);
  // The metro's today: its places rank after every later day's, and saving one there needs the dispatcher's word.
  const today = todayInTz(timezone);

  const takes = (technicianId: string, date: string) => {
    const day = technicians.find(item => item.id === technicianId)?.days[date];
    return day !== undefined && day.member && day.available;
  };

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

  const { drag, press, clickSuppressed, cancel: cancelDrag } = useAppointmentDrag<DragItem>({
    canDrop,
    onStart: item => { onStart?.(item); places.start(subjectOf(item)); },
    // The preview is asked as the card is pressed; the click or drag the press becomes takes it over.
    onPress: item => places.prefetch(subjectOf(item)),
    onSettle: places.settle,
    // A drop before the answer arrives lands as soon as it does.
    onDrop: (_item, cell) => {
      if (overOldSlot(cell) !== null) { unchoose(); return; }
      const kept = placement?.chosen ?? null;
      places.drop(preview => {
        const landed = landing(preview.answer, cell);
        if (forCustomer === null) return landed;
        const decided = verdict(preview.answer, preview.original, landed.spot, landed.plannedStart);
        const reason = decided.kind === "CANNOT_HOLD" ? decided.reason
          : landed.spot.serviceDate < forCustomer.earliest ? "Visits are booked from tomorrow on." : null;
        if (reason === null) return landed;
        setLastRefused({ technicianId: cell.technicianId, date: cell.date, durationMinutes: preview.job.durationMinutes, reason, kept,
          startMinute: landed.plannedStart !== null ? minuteOfDay(landed.plannedStart, timezone) : cell.minute === null ? null : Math.round(cell.minute / 30) * 30 });
        return null;
      });
    },
  });
  /** Said only while the visit is still where it went back to. */
  const refused = lastRefused !== null && drag === null && placement !== null && placement.chosen === lastRefused.kept ? lastRefused : null;

  const chosenVerdict = currentVerdict(placement);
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
    const label = found === undefined ? "Cannot be placed here" : gapLabel(found.gap, key, forCustomer === null ? recommendation(answer, original, today) : null);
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
      // Today's places rank last, so leaving them out never costs a later one its place among the four.
      if (gap === undefined || (forCustomer !== null && option.spot.serviceDate < forCustomer.earliest)) return [];
      const isBest = best !== null && best.key === option.key && Date.parse(best.firstStart.plannedStart) === Date.parse(option.start.plannedStart);
      return [{ option, isBest, drive: addedDriveText(gap), changesWindow: option.start.keepsWindow === false,
        arrival: forCustomer === null ? null : `Arrival ${arrivalText(option.start.window, timezone)}`,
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
        checked: placement.acknowledged, onCheck: places.acknowledge });
    }
    if (onToday && chosenVerdict.kind !== "CANNOT_HOLD") warnings.push({ key: "today", text: "Today's route is already out",
      label: "I will tell the technician", checked: placement.sameDayAcknowledged, onCheck: places.acknowledgeSameDay });
    return { warnings, problem: chosenVerdict.kind === "CANNOT_HOLD" ? chosenVerdict.reason : null, savable: gate.savable,
      byEnter: gate.byEnter, saving: placement.saving, error: placement.saveError, onSave: places.save };
  })();

  /** What the moved visit's own card says while its places are loading. */
  const subjectCaption = placement !== null && placement.subject.kind === "appointment" && placement.status === "loading" ? "Finding places..." : null;

  /** What a picked place says as the visit it will be: when it starts and ends, whose it is and what for. */
  const visitOf = (plannedStart: string, durationMinutes: number): { time: string; customer: string; service: string } | null =>
    forCustomer === null || subjectItem === null || subjectItem.kind !== "job" ? null
      : { time: formatTimeRange(plannedStart, new Date(Date.parse(plannedStart) + durationMinutes * 60_000).toISOString(), timezone),
        customer: subjectItem.job.customerName, service: subjectItem.job.serviceName };

  /** The places, the chosen start's preview and the subject for one technician-day, while something is being placed. */
  const overlay = (technicianId: string, date: string): CellOverlay | undefined => {
    if (placement === null) return undefined;
    const subjectId = placement.subject.kind === "appointment" ? placement.subject.id : null;
    const moving = subjectId !== null;
    const picked = settledSpot !== null;
    const shared = { moving, forCustomer: forCustomer !== null, subjectId, picked, holding, caption: subjectCaption, onDetails, onChoose: choose,
      refused: refused === null || refused.startMinute === null || refused.technicianId !== technicianId || refused.date !== date ? null
        : { startMinute: refused.startMinute, durationMinutes: refused.durationMinutes } };
    const item = subjectItem;
    const colors = item === null ? null : item.kind === "appointment" ? item.appointment.serviceColor : item.job.serviceColor;
    // While dragging, the only preview is where a drop under the pointer would land, in the subject's reason code color
    // as a picked place is; one that cannot hold stays red.
    const hoverGhost = hover === null || hover.technicianId !== technicianId || hover.date !== date || hover.startMinute === null ? null
      : { startMinute: hover.startMinute, durationMinutes: hover.durationMinutes, label: placement.subject.label, kind: hover.kind, ok: hover.ok,
        bands: hover.spot === null ? null : ghostBands(hover.spot), hover: true, detail: hover.detail, visit: null, onPress: null, colors, pick: null,
        place: hover.spot === null || hover.plannedStart === null ? null : placeKey(hover.spot, hover.plannedStart) };
    if (placement.status !== "ready") return { ...shared, windows: [], ghost: hoverGhost, colors };
    const { job } = placement.preview;
    const chosen = placement.chosen;
    // The picked place's preview stands in its window. While the preview is in hand the window is drawn again, so the
    // place it was picked from stays to drop back on until the move is saved or let go of.
    const isChosen = (spot: Spot, plannedStart: string) => drag === null && chosen !== null && chosen.plannedStart !== null
      && spotKey(chosen.spot) === spotKey(spot) && Date.parse(chosen.plannedStart) === Date.parse(plannedStart);
    // Drawn as the visit it will be, the picked place has the column's width, so a place it stands over makes way until it
    // is let go of or picked up. The window's list of times still has every one.
    const pickedAt = forCustomer !== null && drag === null && chosen !== null && chosen.plannedStart !== null && chosen.spot.technicianId === technicianId
      && chosen.spot.serviceDate === date ? Date.parse(chosen.plannedStart) : null;
    const underPicked = (plannedStart: string) => pickedAt !== null && Math.abs(Date.parse(plannedStart) - pickedAt) < job.durationMinutes * 60_000;
    const windows: PlaceWindow[] = placeOptions
      .filter(({ option }) => option.spot.technicianId === technicianId && option.spot.serviceDate === date && !isChosen(option.spot, option.start.plannedStart)
        && !underPicked(option.start.plannedStart))
      .map(({ option, isBest, label, arrival, drive: added, changesWindow }) => ({ key: placeKey(option.spot, option.start.plannedStart), spot: option.spot,
        plannedStart: option.start.plannedStart, startMinute: minuteOfDay(option.start.plannedStart, timezone), durationMinutes: job.durationMinutes,
        time: formatTime(option.start.plannedStart, timezone), label, arrival, best: isBest, drive: added, changesWindow }));
    const here = chosen !== null && chosen.spot.technicianId === technicianId && chosen.spot.serviceDate === date;
    const ghost = drag !== null ? hoverGhost : !here || chosen.plannedStart === null ? null : { startMinute: minuteOfDay(chosen.plannedStart, timezone),
      durationMinutes: job.durationMinutes, label: placement.subject.label, kind: chosenVerdict?.kind ?? "CANNOT_HOLD",
      ok: chosenVerdict !== null && chosenVerdict.kind !== "CANNOT_HOLD", bands: ghostBands(chosen.spot), hover: false, detail: null, visit: visitOf(chosen.plannedStart, job.durationMinutes),
      onPress: item === null ? null : (event: ReactPointerEvent) => press(item, event), colors, pick: movePick, place: null };
    return { ...shared, windows, ghost, colors };
  };

  return { today, drag, press, clickSuppressed, cancelDrag, cardDrag, dropState, overlay, refused, ifSaved, placeOptions, chosenVerdict, pickedHome, holding, holds };
}
