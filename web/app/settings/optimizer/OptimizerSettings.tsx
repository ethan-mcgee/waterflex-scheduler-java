"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { readResponse, type OvernightState } from "@/lib/contracts";
import { solverSettingsView, type SaveSolverSettings, type SolverSettingsView } from "@/lib/clientSettings";
import { momentText, shortUsDate, todayInTz } from "@/lib/date";
import { shortDay } from "@/lib/dayStripCore";
import { FIRST_LUNCH_RULE_DATE, type LunchRuleStateResponse } from "@/lib/lunchBreak";
import { changedLunch, lunchProblem, lunchRuleOf } from "@/lib/lunchDraftCore";
import { bookingDraftOf, bookingInputOf, bookingMissing, bookingProblem, changedBooking, changedRouting, countedBooking, countedRouting, routingDraftOf, routingInputOf, routingMissing,
  routingProblem, shownNumber, type BookingDraft, type RoutingDraft } from "@/lib/optimizerDraftCore";
import { PortalUnreachable, portalFetch } from "@/lib/portalFetch";
import { useNotice } from "@/app/customers/useNotice";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { Button, PageHeader } from "@/app/portal/ui";
import { TabPanel, Tabs } from "@/app/portal/ui/Tabs";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import BookingTab from "./BookingTab";
import { LunchCheck } from "./LunchCheck";
import LunchTab from "./LunchTab";
import OvernightTab from "./OvernightTab";
import RoutingTab from "./RoutingTab";
import { Gate } from "./SettingParts";
import { CHANGED, keepSaved, NOT_SAVED, unsavedText, type Section } from "./section";
import { SaveBar, type BarLine } from "./SaveBar";
import { useLunchSettings, type LunchSettings } from "./useLunchSettings";
import { useOvernightSettings, type OvernightSettings } from "./useOvernightSettings";
import styles from "./optimizer.module.css";

const TAB_LABELS = { booking: "Booking", routing: "Routing and Costs", lunch: "Lunch Break", overnight: "Overnight" } as const;
type TabKey = keyof typeof TAB_LABELS;
const TAB_KEYS: readonly TabKey[] = ["booking", "routing", "lunch", "overnight"];

const NO_SETTINGS = "This client has no settings yet. Nothing is booked or routed for it until Booking and Routing and Costs are both filled in and saved.";
const SAVED: Readonly<Record<SaveSolverSettings["section"], string>> = { booking: "The booking settings were saved.", routing: "The routing and cost settings were saved.", first: "The settings were saved." };

const bookingOf = (view: SolverSettingsView | null): Section<BookingDraft> => ({ values: bookingDraftOf(view?.booking.settings ?? null), version: view?.booking.version ?? null, savedAt: view?.booking.savedAt ?? null });
const routingOf = (view: SolverSettingsView | null): Section<RoutingDraft> => ({ values: routingDraftOf(view?.routing.settings ?? null), version: view?.routing.version ?? null, savedAt: view?.routing.savedAt ?? null });
const countBooking = (section: Section<BookingDraft>) => countedBooking(section.values), countRouting = (section: Section<RoutingDraft>) => countedRouting(section.values);

/** The open tab. It is kept in the address, so a link and the Back button lead to it. */
function useTab(): [TabKey, (key: TabKey) => void] {
  const params = useSearchParams(), asked = params.get("tab"), tab = TAB_KEYS.find(key => key === asked) ?? "booking";
  return [tab, key => {
    if (key === tab) return;
    const next = new URLSearchParams(params);
    next.set("tab", key);
    window.history.pushState(null, "", `?${next.toString()}`);
  }];
}

const never = () => () => {};
/** The client's time zone, or this computer's for a client with no branch to take one from; null until the browser says. */
function useZone(client: string | null): string | null {
  return useSyncExternalStore(never, () => client ?? Intl.DateTimeFormat().resolvedOptions().timeZone, () => client);
}

/**
 * How the active client's visits are booked, routed and optimized. Booking and Routing and Costs are saved apart, each
 * with a version of its own, so two people on different tabs never block each other; a client's first save holds both,
 * since nothing can be booked with only one of them.
 */
export default function OptimizerSettings({ view, timeZone, zoneName, now, today, lunchRule, overnight }: {
  view: SolverSettingsView | null;
  /** The client's time zone, its name and the date there; null while it has no branch. */
  timeZone: string | null; zoneName: string | null; today: string | null;
  /** When the page was read. */
  now: string;
  /** The dated lunch rule and the overnight run; null until the client has settings and a branch. */
  lunchRule: LunchRuleStateResponse | null; overnight: OvernightState | null;
}) {
  const [tab, openTab] = useTab(), zone = useZone(timeZone);
  const latest = useMemo(() => ({ booking: bookingOf(view), routing: routingOf(view) }), [view]);
  const booking = useSyncedDraft(latest.booking, latest.booking, countBooking), routing = useSyncedDraft(latest.routing, latest.routing, countRouting);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ tab: TabKey; text: string } | null>(null);
  const { tell, note } = useNotice(), lunch = useLunchSettings(lunchRule, tell), night = useOvernightSettings(overnight, tell);
  const refresh = useLiveRefresh();
  useLiveHold(busy);

  const onRouting = tab === "routing", { version, savedAt } = onRouting ? routing.draft : booking.draft, first = version === null;
  const changedElsewhere = onRouting ? routing.changedElsewhere : booking.changedElsewhere;
  const typed = { booking: booking.draft.values, routing: routing.draft.values }, saved = { booking: booking.base.values, routing: routing.base.values };
  const problem = first ? bookingProblem(typed.booking, true) ?? routingProblem(typed.routing, true) : onRouting ? routingProblem(typed.routing, false) : bookingProblem(typed.booking, false);
  const count = (first || !onRouting ? changedBooking(typed.booking, saved.booking).length : 0) + (first || onRouting ? changedRouting(typed.routing, saved.routing).length : 0);

  /** What Save Changes sends, or null while something on it is blank or not valid. */
  function request(): SaveSolverSettings | null {
    const bookingInput = bookingInputOf(typed.booking, saved.booking), routingInput = routingInputOf(typed.routing);
    if (version === null) return bookingInput === null || routingInput === null ? null : { section: "first", settings: { ...bookingInput, ...routingInput } };
    if (onRouting) return routingInput === null ? null : { section: "routing", expectedVersion: version, settings: routingInput };
    return bookingInput === null ? null : { section: "booking", expectedVersion: version, settings: bookingInput };
  }
  const ready = busy || changedElsewhere || problem !== null || count === 0 ? null : request();

  async function save(body: SaveSolverSettings) {
    setBusy(true);
    setFailed(null);
    try {
      const response = await portalFetch("/api/clients/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      // Someone saved them first. The reload brings their values, and the bar then offers them.
      if (response.status === 409) { setFailed({ tab, text: CHANGED }); refresh(); return; }
      const stored = await readResponse(response, solverSettingsView);
      if (body.section !== "routing") keepSaved(booking, typed.booking, bookingOf(stored));
      if (body.section !== "booking") keepSaved(routing, typed.routing, routingOf(stored));
      tell(SAVED[body.section]);
      refresh();
    } catch (cause) { setFailed({ tab, text: cause instanceof PortalUnreachable ? cause.message : NOT_SAVED }); }
    finally { setBusy(false); }
  }

  // A refused save whose values the reload then brought has nothing left to say.
  const line: BarLine = failed?.tab === tab && count > 0 ? { kind: "problem", text: failed.text } : problem !== null ? { kind: "problem", text: problem.text }
    : first && (bookingMissing(typed.booking) || routingMissing(typed.routing)) ? { kind: "saved", text: NO_SETTINGS }
    : count > 0 ? { kind: "unsaved", text: unsavedText(count) }
    : { kind: "saved", text: savedAt === null || zone === null ? "" : `Last saved ${momentText(savedAt, zone)}` };
  const current = onRouting ? routing : booking;

  return (
    <div className={styles.page} data-fit-screen={tab === "booking" || (tab === "lunch" && lunch.state !== null) ? "settings" : undefined}>
      <PageHeader className={styles.header} crumbs={["Settings", "Optimizer Settings"]} title="Optimizer Settings" />
      <Tabs id="optimizer" label="Optimizer settings" selected={tab} onSelect={openTab}
        items={TAB_KEYS.map(key => ({ key, label: TAB_LABELS[key], unsaved: { booking: booking.edited, routing: routing.edited, lunch: lunch.state !== null && lunch.draft.edited, overnight: overnight !== null && night.schedule.edited }[key] }))} />
      {/* Only the open one of these is drawn: their drafts are kept here, and Booking and Lunch Break fit themselves to the window. */}
      <TabPanel id="optimizer" tab="booking" selected={tab} className={styles.booking}>
        {tab === "booking" && <BookingTab draft={typed.booking} saved={saved.booking} first={first} today={today ?? (zone === null ? null : todayInTz(zone))}
          onChange={changed => { setFailed(null); booking.setDraft(draft => ({ ...draft, values: { ...draft.values, ...changed } })); }} />}
      </TabPanel>
      <TabPanel id="optimizer" tab="routing" selected={tab}>
        {tab === "routing" && <RoutingTab draft={typed.routing} saved={saved.routing} first={first} windowHours={shownNumber("windowHours", typed.booking.windowHours, saved.booking.windowHours)}
          onChange={changed => { setFailed(null); routing.setDraft(draft => ({ ...draft, values: { ...draft.values, ...changed } })); }} />}
      </TabPanel>
      <TabPanel id="optimizer" tab="lunch" selected={tab} className={styles.lunch}>
        {tab === "lunch" && (lunch.state === null ? <NotReady tab="lunch" settings={view !== null} openBooking={() => openTab("booking")} />
          : <LunchTab draft={lunch.draft.draft} saved={lunch.draft.base} onChange={changed => lunch.draft.setDraft(draft => ({ ...draft, ...changed }))} />)}
      </TabPanel>
      <TabPanel id="optimizer" tab="overnight" selected={tab}>
        {tab === "overnight" && (overnight === null || view === null || timeZone === null || zoneName === null ? <NotReady tab="overnight" settings={view !== null} openBooking={() => openTab("booking")} />
          : <OvernightTab overnight={night} now={now} zone={timeZone} zoneName={zoneName} searchSeconds={view.routing.settings.costSearchSeconds + view.routing.settings.fairnessSearchSeconds} />)}
      </TabPanel>
      {(tab === "booking" || tab === "routing") && <SaveBar line={line} theirs={changedElsewhere ? { message: CHANGED, onLoad: () => { setFailed(null); current.loadLatest(); } } : null}>
        {count > 0 && !first && !busy && !changedElsewhere && <Button variant="text" onClick={() => { setFailed(null); if (onRouting) routing.setDraft(() => routing.base); else booking.setDraft(() => booking.base); }}>Discard Changes</Button>}
        <Button disabled={ready === null} onClick={() => { if (ready !== null) void save(ready); }}>{busy ? "Saving" : "Save Changes"}</Button>
      </SaveBar>}
      {tab === "lunch" && <LunchBar lunch={lunch} />}
      {tab === "overnight" && overnight !== null && timeZone !== null && <OvernightBar schedule={night.schedule} timeZone={timeZone} />}
      {lunch.check !== null && lunch.phase !== null && <LunchCheck {...lunch.check} phase={lunch.phase} onClose={lunch.close} onStart={lunch.start} onAgain={lunch.again} />}
      {note}
    </div>
  );
}

const NEEDS = {
  lunch: { title: "Lunch Break", settings: "Lunch is planned with them.", branch: "Lunch times are" },
  overnight: { title: "Overnight Run", settings: "A run plans with them.", branch: "The run time is" },
} as const;
/** What is missing before a client can have a lunch or an overnight run: its settings, or a branch to take the clock from. */
function NotReady({ tab, settings, openBooking }: { tab: keyof typeof NEEDS; settings: boolean; openBooking: () => void }) {
  const needs = NEEDS[tab];
  return settings ? <Gate title={needs.title} text={`Add a branch first. ${needs.branch} in the client's time zone, which comes from its main branch.`} action={{ label: "Open Branches", href: "/branches" }} />
    : <Gate title={needs.title} text={`Save Booking and Routing and Costs first. ${needs.settings}`} action={{ label: "Open Booking", onPress: openBooking }} />;
}

/** How the lunch break stands. A change to it is not saved from here: Verify Changes checks it first. */
function LunchBar({ lunch: { state, draft, verify, cancel } }: { lunch: LunchSettings }) {
  if (state === null) return null;
  const count = changedLunch(draft.draft, draft.base).length, problem = lunchProblem(draft.draft), rule = lunchRuleOf(draft.draft, draft.base), waiting = state.upcoming.at(-1), { current } = state;
  // A client's first rule has always been in effect, so it has no date to name.
  const first = current.effectiveDate === FIRST_LUNCH_RULE_DATE.toISOString().slice(0, 10);
  const starts = waiting === undefined ? null : !waiting.rule.enabled ? `Lunch stops ${shortDay(waiting.effectiveDate)}. Until then, ${current.rule.enabled ? "today's lunch stays" : "lunch is off"}.`
    : current.rule.enabled ? `The new lunch starts ${shortDay(waiting.effectiveDate)}. Until then, today's lunch stays.` : `Lunch starts ${shortDay(waiting.effectiveDate)}. Until then, lunch is off.`;
  const line: BarLine = problem !== null ? { kind: "problem", text: problem.text } : count > 0 ? { kind: "unsaved", text: unsavedText(count) }
    : { kind: "saved", text: starts ?? (first ? "" : `In effect since ${shortUsDate(current.effectiveDate)}`) };
  return (
    <SaveBar line={line} theirs={draft.changedElsewhere ? { message: "The lunch break changed elsewhere.", onLoad: draft.loadLatest } : null}>
      {count === 0 && cancel !== null && <Button variant="text" onClick={cancel}>Cancel Change</Button>}
      {count > 0 && !draft.changedElsewhere && <Button variant="text" onClick={() => draft.setDraft(() => draft.base)}>Discard Changes</Button>}
      <Button disabled={count === 0 || rule === null || draft.changedElsewhere} onClick={() => { if (rule !== null) verify(rule); }}>Verify Changes</Button>
    </SaveBar>
  );
}

/** How the overnight run's settings stand. A run that is going is not one of them: it is stopped beside the run time. */
function OvernightBar({ schedule, timeZone }: { schedule: OvernightSettings["schedule"]; timeZone: string }) {
  const { problem, failed, changed, savedAt, saving, changedElsewhere, save } = schedule, count = changed.length;
  const line: BarLine = failed !== null && count > 0 ? { kind: "problem", text: failed } : problem !== null ? { kind: "problem", text: problem } : count > 0 ? { kind: "unsaved", text: unsavedText(count) }
    : { kind: "saved", text: savedAt === null ? "" : `Last saved ${momentText(savedAt, timeZone)}` };
  return (
    <SaveBar line={line} theirs={changedElsewhere ? { message: CHANGED, onLoad: schedule.loadTheirs } : null}>
      {count > 0 && !saving && !changedElsewhere && <Button variant="text" onClick={schedule.discard}>Discard Changes</Button>}
      <Button disabled={save === null} onClick={() => save?.()}>{saving ? "Saving" : "Save Changes"}</Button>
    </SaveBar>
  );
}
