"use client";

import { useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { readResponse, errorMessage } from "@/lib/contracts";
import { LUNCH_ORDERS, MAX_LUNCH_MINUTES, MIN_LUNCH_MINUTES, type LunchOrder } from "@/lib/lunchBreak";
import { DAILY_SEARCHES, MAX_BOOKING_DEADLINE_MS, MAX_SEARCH_SECONDS, MIN_BOOKING_DEADLINE_MS, type DailySearch, type SolverSettingsView } from "@/lib/clientSettings";
import { HORIZON_MODES, MAX_FULL_PERCENT, MAX_LEAD_WEEKDAYS, MIN_FULL_PERCENT, MIN_LEAD_WEEKDAYS, type HorizonMode } from "@/lib/bookingHorizonCore";
import ui from "@/app/components/ui.module.css";
import { PageHeader } from "@/app/portal/ui";
import styles from "./settings.module.css";

const savedView = z.object({ version: z.int().nonnegative(), updatedAt: z.iso.datetime() }).loose();

type Draft = {
  regularHourly: string; overtimeHourly: string; mileagePerMile: string; travelBufferPercent: string;
  travelBufferMinutes: string; arrivalBufferPercent: string; arrivalBufferMinMinutes: string; arrivalBufferMaxMinutes: string;
  lunchEnabled: "on" | "off"; lunchDurationMinutes: string; lunchEarliestStart: string; lunchLatestEnd: string; lunchOrder: string;
  fairnessBudgetPercent: string; offerLimit: string; windowHours: string; bookingHorizonWeekdays: string;
  horizonMode: string; horizonLeadWeekdays: string; horizonFullPercent: string;
  dailySearch: string; costSearchSeconds: string; fairnessSearchSeconds: string; unimprovedSearchSeconds: string; bookingDeadlineMs: string; regularWindowThreshold: string;
};

const SEARCH_LABELS: Record<DailySearch, string> = { TABU_KOPT: "Tabu + K opt (recommended)", TABU: "Tabu (previous default)",
  TABU_KOPT_SIZE_3: "Tabu + K opt, short tabu" };
const HORIZON_LABELS: Record<HorizonMode, string> = { FIXED: "Fixed number of weekdays", DYNAMIC: "Follows the schedule" };
const LUNCH_ORDER_LABELS: Record<LunchOrder, string> = { LUNCH_THEN_DRIVE: "Lunch, then drive", DRIVE_THEN_LUNCH: "Drive, then lunch" };

const EMPTY: Draft = { regularHourly: "", overtimeHourly: "", mileagePerMile: "", travelBufferPercent: "",
  // A client without settings starts from the owner's buffer default, the same one existing clients were given.
  travelBufferMinutes: "", arrivalBufferPercent: "25", arrivalBufferMinMinutes: "15", arrivalBufferMaxMinutes: "60",
  // Lunch starts off, with the owner's example rule ready to turn on: one hour between 10:30 and 13:30, eaten after a job.
  lunchEnabled: "off", lunchDurationMinutes: "60", lunchEarliestStart: "10:30", lunchLatestEnd: "13:30", lunchOrder: "LUNCH_THEN_DRIVE",
  fairnessBudgetPercent: "", offerLimit: "", windowHours: "", bookingHorizonWeekdays: "",
  horizonMode: "", horizonLeadWeekdays: "", horizonFullPercent: "",
  dailySearch: "", costSearchSeconds: "", fairnessSearchSeconds: "", unimprovedSearchSeconds: "", bookingDeadlineMs: "", regularWindowThreshold: "" };

function draftOf(view: SolverSettingsView | null): Draft {
  if (view === null) return EMPTY;
  return { regularHourly: view.regularHourly, overtimeHourly: view.overtimeHourly, mileagePerMile: view.mileagePerMile,
    travelBufferPercent: view.travelBufferPercent, travelBufferMinutes: String(view.travelBufferMinutes),
    arrivalBufferPercent: String(view.arrivalBufferPercent), arrivalBufferMinMinutes: String(view.arrivalBufferMinMinutes),
    arrivalBufferMaxMinutes: String(view.arrivalBufferMaxMinutes),
    lunchEnabled: view.lunchEnabled ? "on" : "off", lunchDurationMinutes: String(view.lunchDurationMinutes),
    lunchEarliestStart: clock(view.lunchEarliestStartMinute), lunchLatestEnd: clock(view.lunchLatestEndMinute), lunchOrder: view.lunchOrder,
    fairnessBudgetPercent: view.fairnessBudgetPercent, offerLimit: String(view.offerLimit), windowHours: String(view.windowHours),
    bookingHorizonWeekdays: String(view.bookingHorizonWeekdays), horizonMode: view.horizonMode,
    horizonLeadWeekdays: String(view.horizonLeadWeekdays), horizonFullPercent: String(view.horizonFullPercent), dailySearch: view.dailySearch,
    costSearchSeconds: String(view.costSearchSeconds), fairnessSearchSeconds: String(view.fairnessSearchSeconds),
    unimprovedSearchSeconds: view.unimprovedSearchSeconds === null ? "" : String(view.unimprovedSearchSeconds),
    bookingDeadlineMs: String(view.bookingDeadlineMs), regularWindowThreshold: String(view.regularWindowThreshold) };
}

/** Wall-clock minutes after midnight as the time box shows them; 1440, the end of the day, is 24:00. */
function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** A time of day as minutes after midnight; anything else is sent as typed so the server rejects it. */
function minuteOf(value: string): number | string {
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(value.trim());
  if (value.trim() === "24:00") return 1440;
  return match === null ? value : Number(match[1]) * 60 + Number(match[2]);
}

/** Whole numbers only; anything else is sent as typed so the server rejects it instead of the form guessing. */
function whole(value: string): number | string {
  return /^[0-9]+$/.test(value.trim()) ? Number(value.trim()) : value;
}

export default function SolverSettingsForm({ clientName, initial, overnight }: { clientName: string; initial: SolverSettingsView | null; overnight: ReactNode }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(() => draftOf(initial));
  const [version, setVersion] = useState<number | null>(initial?.version ?? null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(initial?.updatedAt ?? null);
  const [status, setStatus] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const field = (key: keyof Draft) => ({
    value: draft[key],
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const value = event.target.value;
      setDraft(current => ({ ...current, [key]: value }));
    },
  });

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const response = await fetch("/api/clients/settings", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: version, settings: {
          regularHourly: draft.regularHourly, overtimeHourly: draft.overtimeHourly, mileagePerMile: draft.mileagePerMile,
          travelBufferPercent: draft.travelBufferPercent, travelBufferMinutes: whole(draft.travelBufferMinutes),
          arrivalBufferPercent: whole(draft.arrivalBufferPercent), arrivalBufferMinMinutes: whole(draft.arrivalBufferMinMinutes),
          arrivalBufferMaxMinutes: whole(draft.arrivalBufferMaxMinutes),
          lunchEnabled: draft.lunchEnabled === "on", lunchDurationMinutes: whole(draft.lunchDurationMinutes),
          lunchEarliestStartMinute: minuteOf(draft.lunchEarliestStart), lunchLatestEndMinute: minuteOf(draft.lunchLatestEnd),
          lunchOrder: draft.lunchOrder,
          fairnessBudgetPercent: draft.fairnessBudgetPercent, offerLimit: whole(draft.offerLimit), windowHours: whole(draft.windowHours),
          bookingHorizonWeekdays: whole(draft.bookingHorizonWeekdays), horizonMode: draft.horizonMode,
          horizonLeadWeekdays: whole(draft.horizonLeadWeekdays), horizonFullPercent: whole(draft.horizonFullPercent), dailySearch: draft.dailySearch,
          costSearchSeconds: whole(draft.costSearchSeconds), fairnessSearchSeconds: whole(draft.fairnessSearchSeconds),
          // An empty box is the explicit choice "off": every search spends its whole time.
          unimprovedSearchSeconds: draft.unimprovedSearchSeconds.trim() === "" ? null : whole(draft.unimprovedSearchSeconds),
          bookingDeadlineMs: whole(draft.bookingDeadlineMs), regularWindowThreshold: whole(draft.regularWindowThreshold),
        } }) });
      const saved = await readResponse(response, savedView);
      setVersion(saved.version);
      setUpdatedAt(saved.updatedAt);
      setStatus({ kind: "saved", text: "Settings saved." });
      router.refresh();
    } catch (error) {
      setStatus({ kind: "error", text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.page}>
      <PageHeader crumbs={["Settings", "Solver settings"]} title="Solver settings" description={<>
        Booking and routing settings for <strong>{clientName}</strong>. They are sent with every booking and daily
        routing calculation for this client once booking and dispatch run through the public scheduling API.
      </>} />
      {version === null &&
        <p className={styles.notice} role="status">This client has no settings yet. Nothing is booked or routed for it until they are saved.</p>}
      <form onSubmit={event => void save(event)} className={styles.form}>
        <section className={ui.card}>
          <h2>Booking</h2>
          <Row label="Offers per search" hint="How many appointment choices a customer sees, 1 to 4.">
            <select {...field("offerLimit")} required>
              {draft.offerLimit === "" && <option value="">Choose</option>}
              {[1, 2, 3, 4].map(limit => <option key={limit} value={String(limit)}>{limit}</option>)}
            </select>
          </Row>
          <Row label="Arrival window" hint="How long each offered arrival window is, 1 to 8 hours. Windows start on the hour.">
            <select {...field("windowHours")} required>
              {draft.windowHours === "" && <option value="">Choose</option>}
              {[1, 2, 3, 4, 5, 6, 7, 8].map(hours => <option key={hours} value={String(hours)}>{hours}</option>)}
            </select> <span>hours</span>
          </Row>
          <Row label="Booking horizon" hint="Fixed books the same number of weekdays every time. Follows the schedule books a few weekdays past the furthest booked-out weekday; overnight runs cover the same days.">
            <select {...field("horizonMode")} required>
              {draft.horizonMode === "" && <option value="">Choose</option>}
              {HORIZON_MODES.map(mode => <option key={mode} value={mode}>{HORIZON_LABELS[mode]}</option>)}
            </select>
          </Row>
          <Row label={draft.horizonMode === "DYNAMIC" ? "Longest horizon" : "Horizon length"}
            hint={draft.horizonMode === "DYNAMIC" ? "The furthest customers can book, in weekdays from tomorrow, 1 to 15." : "How many weekdays ahead customers can book, starting tomorrow, 1 to 15."}>
            <input inputMode="numeric" {...field("bookingHorizonWeekdays")} required /> <span>weekdays</span>
          </Row>
          <Row label="Weekdays past booked out" hint={`For a horizon that follows the schedule: weekdays added past the furthest booked-out weekday, ${MIN_LEAD_WEEKDAYS} to ${MAX_LEAD_WEEKDAYS}. Days nobody works are not counted.`}>
            <input inputMode="numeric" {...field("horizonLeadWeekdays")} required /> <span>weekdays</span>
          </Row>
          <Row label="Booked out at" hint={`For a horizon that follows the schedule: how much of the technicians' open time their routes must fill, from shift start to the end of the last visit, ${MIN_FULL_PERCENT} to ${MAX_FULL_PERCENT}.`}>
            <input inputMode="numeric" {...field("horizonFullPercent")} required /> <span>%</span>
          </Row>
          <Row label="Search deadline" hint={`How long a booking search may take before it answers with what it found, ${MIN_BOOKING_DEADLINE_MS} to ${MAX_BOOKING_DEADLINE_MS}.`}>
            <input inputMode="numeric" {...field("bookingDeadlineMs")} required /> <span>ms</span>
          </Row>
          <Row label="Window threshold" hint="Distinct regular windows a first pass must exceed before the search stops widening early. Lower answers faster; higher looks harder for more windows.">
            <input inputMode="numeric" {...field("regularWindowThreshold")} required /> <span>windows</span>
          </Row>
        </section>
        <section className={ui.card}>
          <h2>Daily routing and costs</h2>
          <p className={ui.sectionLabel}>Booking also ranks choices by these costs.</p>
          <Row label="Regular pay" hint="Per technician hour."><span>$</span> <input inputMode="decimal" {...field("regularHourly")} required /></Row>
          <Row label="Overtime pay" hint="Per technician overtime hour."><span>$</span> <input inputMode="decimal" {...field("overtimeHourly")} required /></Row>
          <Row label="Mileage" hint="Per mile driven."><span>$</span> <input inputMode="decimal" {...field("mileagePerMile")} required /></Row>
          <Row label="Travel buffer" hint="Extra time added to each drive, as a share of the drive.">
            <input inputMode="decimal" {...field("travelBufferPercent")} required /> <span>%</span>
          </Row>
          <Row label="Travel buffer per drive" hint="Fixed extra minutes added to each drive, 0 to 120.">
            <input inputMode="numeric" {...field("travelBufferMinutes")} required /> <span>minutes</span>
          </Row>
          <Row label="Arrival buffer" hint="The end of each arrival window the plan avoids, so a long job or a stop does not make the technician late. A share of the window, 0 to 50. Jobs are never left unplanned to keep it.">
            <input inputMode="numeric" {...field("arrivalBufferPercent")} required /> <span>% of the window</span>
          </Row>
          <Row label="Arrival buffer limits" hint="The buffer is at least the first and at most the second number of minutes, 0 to 240, and never more than half the window. A maximum of 0 turns it off.">
            <input inputMode="numeric" {...field("arrivalBufferMinMinutes")} required /> <span>to</span>{" "}
            <input inputMode="numeric" {...field("arrivalBufferMaxMinutes")} required /> <span>minutes</span>
          </Row>
          <Row label="Fairness budget" hint="How much a daily plan's cost may rise to spread work more evenly. 0 means fairness only breaks ties.">
            <input inputMode="decimal" {...field("fairnessBudgetPercent")} required /> <span>%</span>
          </Row>
        </section>
        <section className={ui.card}>
          <h2>Lunch break</h2>
          <p className={ui.sectionLabel}>
            Every technician gets an unpaid lunch inside this window, at a customer or at their start or end point, never
            on the road. The scheduler picks a time for each technician, so lunches differ by route. It is not paid and does not count toward overtime or the
            daily limit. A day gets no lunch when the shift does not cover the whole window or time off overlaps it.
          </p>
          <Row label="Lunch" hint="On gives every technician a lunch on every day that fits the window.">
            <select aria-label="Lunch break" {...field("lunchEnabled")} required>
              <option value="off">Off</option>
              <option value="on">On</option>
            </select>
          </Row>
          <Row label="Lunch length" hint={`How long each lunch is, ${MIN_LUNCH_MINUTES} to ${MAX_LUNCH_MINUTES} minutes.`}>
            <input inputMode="numeric" {...field("lunchDurationMinutes")} required /> <span>minutes</span>
          </Row>
          <Row label="Lunch window" hint="The earliest a lunch may start and the latest it may end, in the metro's local time. The window must hold the whole lunch.">
            <input type="time" aria-label="Lunch earliest start" {...field("lunchEarliestStart")} required /> <span>to</span>{" "}
            <input type="time" aria-label="Lunch latest end" {...field("lunchLatestEnd")} required />
          </Row>
          <Row label="Lunch order" hint="When lunch falls between two jobs: eat at the customer just finished and then drive on, or drive to the next customer and eat before starting. Before the first drive out or after the last drive home, lunch is taken at the start or end point instead.">
            <select aria-label="Lunch order" {...field("lunchOrder")} required>
              {LUNCH_ORDERS.map(order => <option key={order} value={order}>{LUNCH_ORDER_LABELS[order]}</option>)}
            </select>
          </Row>
          {draft.lunchEnabled === "on" && initial?.lunchEnabled !== true &&
            <p className={styles.notice} role="status">
              Days that are already booked without room for lunch will show as not holding and get no new offers until they
              are repaired. Check upcoming days after saving.
            </p>}
        </section>
        <section className={ui.card}>
          <h2>Daily search</h2>
          <p className={ui.sectionLabel}>
            Used for dispatch proposals, overnight runs and time-off repairs. A proposal waits for the whole search time,
            and an overnight run spends it on each day. Together the two times may be at most {MAX_SEARCH_SECONDS} seconds.
          </p>
          <Row label="Search method" hint="Tabu + K opt also moves runs of visits and untangles routes; it found cheaper plans in the Tabu variant study.">
            <select {...field("dailySearch")} required>
              {draft.dailySearch === "" && <option value="">Choose</option>}
              {DAILY_SEARCHES.map(search => <option key={search} value={search}>{SEARCH_LABELS[search]}</option>)}
            </select>
          </Row>
          <Row label="Cost search time" hint="Seconds spent looking for the lowest-cost plan, 5 to 240. A repair spends both times here.">
            <input inputMode="numeric" {...field("costSearchSeconds")} required /> <span>seconds</span>
          </Row>
          <Row label="Fairness search time" hint="Seconds then spent spreading work more evenly within the fairness budget. 0 skips it.">
            <input inputMode="numeric" {...field("fairnessSearchSeconds")} required /> <span>seconds</span>
          </Row>
          <Row label="Stop when unimproved" hint="Optional. Each search ends early once its best plan has not improved for this many seconds, from 1 up to the seconds spent looking for the lowest-cost plan. Leave empty to always use the whole time.">
            <input inputMode="numeric" {...field("unimprovedSearchSeconds")} /> <span>seconds</span>
          </Row>
        </section>
        <div className={styles.actions}>
          <button type="submit" className={`${ui.button} ${ui.buttonBrand}`} disabled={saving}>{saving ? "Saving" : "Save settings"}</button>
          {updatedAt && <small>Last saved {new Date(updatedAt).toLocaleString()}</small>}
          {status && <p role={status.kind === "error" ? "alert" : "status"} className={status.kind === "error" ? styles.error : styles.saved}>{status.text}</p>}
        </div>
      </form>
      {overnight}
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <label className={styles.row}>
      <span className={styles.label}>{label}<small>{hint}</small></span>
      <span className={styles.control}>{children}</span>
    </label>
  );
}
