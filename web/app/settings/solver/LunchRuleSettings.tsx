"use client";

import { useState, type ChangeEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { z } from "zod";
import { errorMessage, readResponse } from "@/lib/contracts";
import { INITIAL_LUNCH_RULE, LUNCH_ORDERS, lunchRuleCheckResponse, lunchRuleRefusal, lunchRuleStateResponse, MAX_LUNCH_MINUTES, MIN_LUNCH_MINUTES,
  UNHELD_REASON_TEXT, type AffectedLunchDay, type LunchOrder, type LunchRule, type LunchRuleCheckResponse, type LunchRuleStateResponse } from "@/lib/lunchBreak";
import ui from "@/app/components/ui.module.css";
import { ChangedElsewhere } from "@/app/portal/ui";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import styles from "./settings.module.css";

const ORDER_LABELS: Record<LunchOrder, string> = { LUNCH_THEN_DRIVE: "Lunch, Then Drive", DRIVE_THEN_LUNCH: "Drive, Then Lunch" };

type Draft = { enabled: "on" | "off"; durationMinutes: string; earliestStart: string; latestEnd: string; order: string };

/** Wall-clock minutes after midnight as the time box shows them; 1440, the end of the day, is 24:00. */
function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** A time of day as minutes after midnight; anything else is sent as typed so the server rejects it. */
function minuteOf(value: string): number | string {
  if (value.trim() === "24:00") return 1440;
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(value.trim());
  return match === null ? value : Number(match[1]) * 60 + Number(match[2]);
}

/** Whole numbers only; anything else is sent as typed so the server rejects it instead of the form guessing. */
function whole(value: string): number | string {
  return /^[0-9]+$/.test(value.trim()) ? Number(value.trim()) : value;
}

function draftOf(rule: LunchRule): Draft {
  return { enabled: rule.enabled ? "on" : "off", durationMinutes: String(rule.durationMinutes), earliestStart: clock(rule.earliestStartMinute),
    latestEnd: clock(rule.latestEndMinute), order: rule.order };
}

/** A calendar date as the page shows it, read as the date itself rather than a moment in some time zone. */
function day(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

function describe(rule: LunchRule): string {
  if (!rule.enabled) return "Off";
  return `${rule.durationMinutes} minutes between ${clock(rule.earliestStartMinute)} and ${clock(rule.latestEndMinute)}, ${ORDER_LABELS[rule.order].toLowerCase()}`;
}

type Status = { kind: "saved" | "error"; text: string; affected?: AffectedLunchDay[] };

/**
 * The client's dated lunch rule. A change is checked first against every booked day: it can start now only when no
 * booked day that holds today would stop holding under it, and it can always start on the soonest date it breaks no
 * booked day, the day after the last one it would break.
 */
/** `missing` says why `initial` is null: no solver settings yet, or no branch to take the client's time zone from. */
export default function LunchRuleSettings({ initial, missing }: { initial: LunchRuleStateResponse | null; missing: "SETTINGS" | "BRANCH" }) {
  const router = useRouter();
  // The rule as the page last loaded it, which a save, or a change made elsewhere, reloads. A save's own answer shows
  // until that reload arrives.
  const [saved, setSaved] = useState<{ from: LunchRuleStateResponse | null; state: LunchRuleStateResponse } | null>(null);
  const state = saved !== null && saved.from === initial ? saved.state : initial;
  // The editor opens on the latest rule, the one a new change would follow, and follows it while untouched.
  const latest = draftOf(state?.upcoming.at(-1)?.rule ?? state?.current.rule ?? INITIAL_LUNCH_RULE);
  const { draft, setDraft, changedElsewhere, loadLatest, markSaved } = useSyncedDraft(latest, latest);
  const [check, setCheck] = useState<{ rule: unknown; result: LunchRuleCheckResponse } | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  useLiveHold(busy);
  // A check answers for the rule as it was shown; once the rule changes, it no longer does.
  const shownKey = JSON.stringify(state);
  const [checkedOn, setCheckedOn] = useState(shownKey);
  if (checkedOn !== shownKey) { setCheckedOn(shownKey); setCheck(null); }

  if (state === null) return (
    <section className={ui.card} aria-label="Lunch Break">
      <h2>Lunch Break</h2>
      <p className={styles.notice} role="status">{missing === "SETTINGS" ? "Save the solver settings first. The lunch rule starts from them."
        : "Add a branch first. Lunch times are in the client's time zone, which comes from its main branch."}</p>
    </section>
  );

  const field = (key: keyof Draft) => ({
    value: draft[key],
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const value = event.target.value;
      setDraft(current => ({ ...current, [key]: value }));
      // A check answers for the rule it was run on; any edit needs a new one.
      setCheck(null);
      setStatus(null);
    },
  });
  const rule = () => ({ enabled: draft.enabled === "on", order: draft.order, durationMinutes: whole(draft.durationMinutes),
    earliestStartMinute: minuteOf(draft.earliestStart), latestEndMinute: minuteOf(draft.latestEnd) });

  async function run(step: () => Promise<void>) {
    setBusy(true); setStatus(null);
    try { await step(); }
    catch (error) { setStatus({ kind: "error", text: errorMessage(error) }); }
    finally { setBusy(false); }
  }

  const checkChange = () => run(async () => {
    const sent = rule();
    const response = await fetch("/api/clients/lunch-rule/check", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rule: sent }) });
    const result = await readResponse(response, lunchRuleCheckResponse);
    setCheck({ rule: sent, result });
    if (result.unchanged) setStatus({ kind: "saved", text: "This is already the rule, with nothing to change." });
  });

  /**
   * Saves or cancels; a refusal that names booked days shows them, and the check is run again on the next try. Each one
   * sends the rule as the page showed it, so the server refuses it when the rule has changed elsewhere since.
   */
  async function send(method: "PUT" | "DELETE", body: Record<string, unknown>, done: string) {
    if (state === null) return;
    const seen = [state.current, ...state.upcoming];
    const response = await fetch("/api/clients/lunch-rule", { method, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, seen }) });
    if (response.status === 409) {
      const raw: unknown = await response.json().catch(() => undefined);
      const refused = lunchRuleRefusal.safeParse(raw);
      setCheck(null);
      setStatus(refused.success ? { kind: "error", text: refused.data.error, affected: refused.data.affected }
        : { kind: "error", text: errorMessage(raw, "This change was refused. Check it again.") });
      return;
    }
    const answer = await readResponse(response, lunchRuleStateResponse);
    setSaved({ from: initial, state: answer });
    markSaved(draftOf(answer.upcoming.at(-1)?.rule ?? answer.current.rule));
    setCheck(null);
    setStatus({ kind: "saved", text: done });
    router.refresh();
  }

  const applyNow = (date: string) => run(() => send("PUT", { rule: check?.rule, when: "NOW" }, `Lunch rule saved. It applies from ${day(date)}.`));
  const applySoonest = (date: string) =>
    run(() => send("PUT", { rule: check?.rule, when: "SOONEST", date }, `Lunch rule saved. It applies from ${day(date)}.`));
  const cancel = (date: string) => run(() => send("DELETE", {}, `The change from ${day(date)} is cancelled.`));

  const result = check?.result ?? null;
  return (
    <section className={ui.card} aria-label="Lunch Break">
      <h2>Lunch Break</h2>
      <p className={ui.sectionLabel}>
        Every technician gets an unpaid lunch inside this window, at a customer or at their start or end point, never on the
        road. The scheduler picks a time for each technician, so lunches differ by route. It is not paid and does not count
        toward overtime or the daily limit. A day gets no lunch when the shift does not cover the whole window or time off
        overlaps it.
      </p>
      {changedElsewhere && <ChangedElsewhere message="The lunch rule changed elsewhere." onLoad={() => { loadLatest(); setCheck(null); setStatus(null); }} />}
      <dl className={styles.ruleSummary}>
        <div><dt>In Effect</dt><dd>{describe(state.current.rule)}</dd></div>
        {state.upcoming.map((version, index) => <div key={version.effectiveDate}>
          <dt>From {day(version.effectiveDate)}</dt>
          <dd>{describe(version.rule)}{" "}
            {/* Changes are cancelled from the latest back, so each one cancelled restores the rule before it. */}
            {index === state.upcoming.length - 1 &&
              <button type="button" className={ui.button} onClick={() => void cancel(version.effectiveDate)} disabled={busy}>Cancel Change</button>}</dd>
        </div>)}
      </dl>
      <Row label="Lunch" hint="On gives every technician a lunch on every day that fits the window.">
        <select aria-label="Lunch break" {...field("enabled")} required>
          <option value="off">Off</option>
          <option value="on">On</option>
        </select>
      </Row>
      <Row label="Lunch Length" hint={`How long each lunch is, ${MIN_LUNCH_MINUTES} to ${MAX_LUNCH_MINUTES} minutes.`}>
        <input inputMode="numeric" aria-label="Lunch Length" {...field("durationMinutes")} required /> <span>minutes</span>
      </Row>
      <Row label="Lunch Window" hint="The earliest a lunch may start and the latest it may end, in the metro's local time. The window must hold the whole lunch.">
        <input type="time" aria-label="Lunch earliest start" {...field("earliestStart")} required /> <span>to</span>{" "}
        <input type="time" aria-label="Lunch latest end" {...field("latestEnd")} required />
      </Row>
      <Row label="Lunch Order" hint="When lunch falls between two jobs: eat at the customer just finished and then drive on, or drive to the next customer and eat before starting. Before the first drive out or after the last drive home, lunch is taken at the start or end point instead.">
        <select aria-label="Lunch Order" {...field("order")} required>
          {LUNCH_ORDERS.map(order => <option key={order} value={order}>{ORDER_LABELS[order]}</option>)}
        </select>
      </Row>
      <p className={`${ui.sectionLabel} ${styles.ruleNote}`}>
        A change applies from {day(state.immediateDate)} when no booked day would stop holding under it, otherwise from the
        day after the last booked day it would break.
      </p>
      <div className={styles.actions}>
        {result === null || result.unchanged
          ? <button type="button" className={`${ui.button} ${ui.buttonBrand}`} onClick={() => void checkChange()} disabled={busy || changedElsewhere}>
            {busy ? "Checking" : "Check Change"}</button>
          : result.now.affected.length === 0
            ? <button type="button" className={`${ui.button} ${ui.buttonBrand}`} onClick={() => void applyNow(result.now.date)} disabled={busy || changedElsewhere}>
              Apply From {day(result.now.date)}</button>
            : <>
              {/* The booked days listed below hold it back; from the day after the last of them, it breaks none. */}
              <button type="button" className={`${ui.button} ${ui.buttonBrand}`} onClick={() => void applySoonest(result.soonest.date)} disabled={busy || changedElsewhere}>
                Apply From {day(result.soonest.date)}</button>
              <button type="button" className={ui.button} disabled>Apply From {day(result.now.date)}</button>
            </>}
        {status && <p role={status.kind === "error" ? "alert" : "status"} className={status.kind === "error" ? styles.error : styles.saved}>{status.text}</p>}
      </div>
      {result !== null && !result.unchanged && <Affected heading={`Booked Days That Keep This Change From Applying Before ${day(result.soonest.date)}`}
        days={result.now.affected} none="No booked day would break, so it can apply now." />}
      {status?.affected !== undefined && <Affected heading="Booked Days This Change Would Break" days={status.affected} none="" />}
    </section>
  );
}

/** The booked technician-days a change would break, so the admin can repair them or keep the change for later. */
function Affected({ heading, days, none }: { heading: string; days: z.infer<typeof lunchRuleCheckResponse>["now"]["affected"]; none: string }) {
  if (days.length === 0) return none === "" ? null : <p className={styles.saved} role="status">{none}</p>;
  return (
    <div className={styles.affected} role="group" aria-label={heading}>
      <h3>{heading}</h3>
      <ul>
        {days.map(item => <li key={`${item.technicianId}|${item.serviceDate}`}>
          <span>{day(item.serviceDate)}</span><span>{item.technicianName}</span><span>{UNHELD_REASON_TEXT[item.reason]}</span>
        </li>)}
      </ul>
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
