import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { cardLayout } from "@/lib/calendarFitCore";
import { formatTimeRange } from "@/lib/date";
import type { LanePlace } from "@/lib/scheduleLanes";
import { workOrderLabel } from "@/lib/workOrdersDayCore";
import type { ScheduleAppointment } from "./types";
import { VisitLines } from "./CalendarParts";
import styles from "./calendar.module.css";

/** A drive band of a visit's block: its height on the timeline and what it says. */
export interface DriveBand { px: number; minutes: number; label: string }

/** How a visit card stands out while something is being placed. */
export type CardEmphasis = "selected" | "dimmed" | "trace";
const EMPHASIS_CLASS: Record<CardEmphasis, string | undefined> = {
  selected: styles.selectedCard, dimmed: styles.dimmedCard, trace: styles.traceCard,
};
export type CardStand = "returns" | "held";
const STAND_CLASS: Record<CardStand, string | undefined> = { returns: styles.returnCard, held: styles.heldCard };

/** The share of the column a shape takes in its lane: its left edge and width inside the cell's side margins. */
export function laneStyle(lane: LanePlace | undefined): CSSProperties {
  if (lane === undefined || lane.lanes < 2) return {};
  return { left: `calc(0.35rem + (100% - 0.7rem) * ${lane.lane} / ${lane.lanes})`, right: "auto",
    width: `calc((100% - 0.7rem) / ${lane.lanes} - 2px)` };
}

/** The lane as data attributes, for tests and styles; nothing when the shape has the column to itself. */
export function laneData(lane: LanePlace | undefined): Record<string, number> {
  return lane === undefined || lane.lanes < 2 ? {} : { "data-lane": lane.lane, "data-lanes": lane.lanes };
}

/** A visit as the calendar draws it: its lines, and the drive around it once drive times are in. */
export function AppointmentCard({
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
  /** Null where the visit is only looked at: its card is then no button, and cannot be pressed, dragged or tabbed to. */
  onSelect: ((appointment: ScheduleAppointment) => void) | null;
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
  // The band shows the minutes; where the drive goes is in its title, so the day stays quiet until it is pointed at.
  const band = (part: DriveBand, edge: "before" | "after") => (
    <span className={styles.driveBand} style={{ height: part.px }} data-drive={edge} data-drive-minutes={part.minutes} title={part.label}>
      <span className={styles.driveLabel} style={{ color: colors.text }}>{part.minutes} min</span>
    </span>
  );
  // Drawn from the category's color: the visit solid, its drive the same color, lighter.
  const blockStyle: CSSProperties & Record<"--svc", string> = { "--svc": colors.color, color: colors.text, ...timelineStyle };
  const shared = {
    className: `${styles.card} ${styles.visitBlock} ${timelineStyle ? styles.timelineCard : ""} ${emphasis === undefined ? "" : EMPHASIS_CLASS[emphasis] ?? ""} ${ifSaved === undefined ? "" : styles.retimedCard} ${stand === undefined ? "" : STAND_CLASS[stand] ?? ""} ${onSelect === null ? styles.readOnlyCard : ""}`,
    style: blockStyle,
    title: stand === "returns" ? `Put ${appointment.customerName} back where it is now`
      : stand === "held" ? `${appointment.customerName}, ${label}. Put the moving visit back, save or cancel it to pick this one.`
      : `${appointment.customerName}, ${label}`,
    "data-appointment-id": appointment.id,
    "data-emphasis": emphasis,
    "data-retimed": ifSaved === undefined ? undefined : "true",
    "data-stand": stand,
    ...laneData(lane),
  };
  const content = (
    <>
      {drive?.before && band(drive.before, "before")}
      {/* The time a picked place would give the visit takes the account line, so the card stays its booked height. */}
      <VisitLines layout={layout} visit={{ time, customerName: appointment.customerName, accountNumber: appointment.accountNumber, label, postalCode: appointment.postalCode, request: appointment.workOrder.customerRequest }}
        note={caption !== undefined ? <span className={`${styles.cardWas} ${styles.visitWas}`} data-subject-caption>{caption}</span>
          : ifSaved !== undefined ? <span className={`${styles.cardWas} ${styles.visitWas}`}>{ifSaved} if saved</span> : null} />
      {drive?.after && band(drive.after, "after")}
    </>
  );
  if (onSelect === null) return <div {...shared}>{content}</div>;
  return (
    <button {...shared} type="button" onPointerDown={drag ? (event) => drag.press(appointment, event) : undefined}
      onClick={() => { if (!drag?.clickSuppressed()) onSelect(appointment); }}>
      {content}
    </button>
  );
}
