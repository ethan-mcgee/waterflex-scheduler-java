import { Car, MapPin } from "lucide-react";
import { ChoiceField } from "@/app/portal/ui/fields";
import { MAX_SEARCH_SECONDS } from "@/lib/clientSettings";
import { changedRouting, routingProblem, SEARCH_LABELS, SEARCH_OPTIONS, shownNumber, type NumberKey, type RoutingDraft, type RoutingKey } from "@/lib/optimizerDraftCore";
import { exampleArrival, exampleCosts, exampleDrive, exampleSearch, type Span } from "@/lib/optimizerExamplesCore";
import { GraphicFrame } from "./GraphicFrame";
import { BUFFERS_HELP, COSTS_HELP, SEARCH_HELP } from "./helpTexts";
import { FieldRow, NumberField, SectionHead } from "./SettingParts";
import styles from "./optimizer.module.css";

/** What a day costs, the time kept free, and how long a day is searched. `first` is a client with no settings to compare with. */
export default function RoutingTab({ draft, saved, first, windowHours, onChange }: {
  draft: RoutingDraft; saved: RoutingDraft; first: boolean;
  /** The arrival window on the Booking tab, saved or not, which the arrival buffer is a share of; null while it has none. */
  windowHours: number | null; onChange: (changed: Partial<RoutingDraft>) => void;
}) {
  const changed = first ? [] : changedRouting(draft, saved), problem = routingProblem(draft, first);
  const has = (key: RoutingKey) => changed.includes(key);
  const shown = (key: NumberKey & RoutingKey) => shownNumber(key, draft[key], saved[key]);
  const number = (field: NumberKey & RoutingKey) => <NumberField field={field} text={draft[field]} saved={saved[field]} changed={has(field)} invalid={problem?.key === field} onChange={text => onChange({ [field]: text })} />;
  return (
    <div className={styles.columns}>
      <section className={styles.column} aria-label="Costs">
        <div className={styles.form}>
          <SectionHead help={COSTS_HELP} />
          <FieldRow columns={2}>{number("regularHourly")}{number("overtimeHourly")}{number("mileagePerMile")}{number("fairnessBudgetPercent")}</FieldRow>
        </div>
        <div className={styles.shown}><DayCosts regular={shown("regularHourly")} overtime={shown("overtimeHourly")} mileage={shown("mileagePerMile")} fairnessPercent={shown("fairnessBudgetPercent")} /></div>
      </section>
      <section className={styles.column} aria-label="Buffers">
        <div className={styles.form}>
          <SectionHead help={BUFFERS_HELP} />
          <FieldRow columns={2}>{number("travelBufferPercent")}{number("travelBufferMinutes")}</FieldRow>
          <FieldRow columns={3}>{number("arrivalBufferPercent")}{number("arrivalBufferMinMinutes")}{number("arrivalBufferMaxMinutes")}</FieldRow>
        </div>
        <div className={styles.shown}>
          <TravelBuffer percent={shown("travelBufferPercent")} minutes={shown("travelBufferMinutes")} />
          <ArrivalBuffer windowHours={windowHours} percent={shown("arrivalBufferPercent")} atLeast={shown("arrivalBufferMinMinutes")} atMost={shown("arrivalBufferMaxMinutes")} />
        </div>
      </section>
      <section className={styles.column} aria-label="Search Time">
        <div className={styles.form}>
          <SectionHead help={SEARCH_HELP} />
          <FieldRow columns={1}>
            <ChoiceField label="Search Method" value={draft.dailySearch} options={SEARCH_OPTIONS} changed={has("dailySearch")} was={has("dailySearch") && saved.dailySearch !== "" ? `Was ${SEARCH_LABELS[saved.dailySearch]}` : null}
              onChange={dailySearch => onChange({ dailySearch })} />
          </FieldRow>
          <FieldRow columns={3}>{number("costSearchSeconds")}{number("fairnessSearchSeconds")}{number("unimprovedSearchSeconds")}</FieldRow>
        </div>
        <div className={styles.shown}><SearchTimes optimization={shown("costSearchSeconds")} fairness={shown("fairnessSearchSeconds")} earlyStopping={shown("unimprovedSearchSeconds")} /></div>
      </section>
    </div>
  );
}

const at = ({ left, width }: Span) => ({ left: `${left}%`, width: `${width}%` });

/** What a color on a bar stands for; `none` is a row that is no part of the bar. */
type PartKind = "first" | "second" | "third" | "most" | "over" | "none";
interface PartRow { kind: PartKind; name: string; note?: string; value: string }

/** Two totals, the bar that adds up to them, and what each part of it is. */
function Breakdown({ totals, bar, rows }: { totals: readonly { value: string; name: string; tone?: "quiet" | "over" }[]; bar: readonly { kind: PartKind; span: Span }[]; rows: readonly PartRow[] }) {
  return <>
    <dl className={styles.totals}>{totals.map(({ value, name, tone }) => <div key={name}><dt>{name}</dt><dd data-tone={tone}>{value}</dd></div>)}</dl>
    <div className={styles.bar} aria-hidden>{bar.map(({ kind, span }) => <i key={kind} data-part={kind} style={at(span)} />)}</div>
    <ul className={styles.parts}>{rows.map(({ kind, name, note, value }) => <li key={name}><i data-part={kind} aria-hidden /><span>{name}</span><small>{note}</small><b>{value}</b></li>)}</ul>
  </>;
}

const COST_PARTS = { regular: "first", overtime: "second", mileage: "third", fairness: "most" } as const;

function DayCosts({ regular, overtime, mileage, fairnessPercent }: Record<"regular" | "overtime" | "mileage" | "fairnessPercent", number | null>) {
  const title = "An Example Day Costs";
  if (regular === null || overtime === null || mileage === null || fairnessPercent === null) return <GraphicFrame title={title} empty />;
  const { total, most, parts } = exampleCosts({ regular, overtime, mileage, fairnessPercent });
  return <GraphicFrame title={title}><Breakdown totals={[{ value: total, name: "Total" }, { value: most, name: "Most With Fairness", tone: "quiet" }]}
    bar={parts.map(({ key, span }) => ({ kind: COST_PARTS[key], span }))} rows={parts.map(({ key, name, rate, cost }) => ({ kind: COST_PARTS[key], name, note: rate, value: cost }))} /></GraphicFrame>;
}

function SearchTimes({ optimization, fairness, earlyStopping }: Record<"optimization" | "fairness" | "earlyStopping", number | null>) {
  const title = "Searching One Day Takes";
  if (optimization === null || fairness === null || earlyStopping === null) return <GraphicFrame title={title} empty />;
  const example = exampleSearch(optimization, fairness, MAX_SEARCH_SECONDS);
  return <GraphicFrame title={title}><Breakdown totals={[{ value: `${example.together} s`, name: "Together", tone: example.over ? "over" : undefined }, { value: `${MAX_SEARCH_SECONDS} s`, name: "Limit", tone: "quiet" }]}
    bar={[{ kind: "first", span: example.optimization }, { kind: "second", span: example.fairness }, { kind: "over", span: example.past }]}
    rows={[{ kind: "first", name: "Optimization", value: `${optimization} s` }, { kind: "second", name: "Fairness", value: `${fairness} s` },
      { kind: "none", name: "Early Stopping", note: earlyStopping === 0 ? "Off, uses all the time" : "without a better plan", value: `${earlyStopping} s` }]} /></GraphicFrame>;
}

function TravelBuffer({ percent, minutes }: { percent: number | null; minutes: number | null }) {
  const title = "Travel Buffer";
  if (percent === null || minutes === null) return <GraphicFrame title={title} empty />;
  const { line, drive, buffer, extra, spans } = exampleDrive(percent, minutes);
  return (
    <GraphicFrame title={title} lead={line}>
      <div className={styles.road} aria-hidden>
        <i data-part="drive" style={at(spans.drive)} /><i data-part="first" style={at(spans.buffer)} /><i data-part="second" style={at(spans.extra)} />
        <Car size={24} style={{ left: 0 }} /><MapPin size={24} style={{ left: "100%" }} />
      </div>
      <ul className={styles.roadParts}><li><i data-part="drive" aria-hidden /><b>{drive}</b>Drive</li><li><i data-part="first" aria-hidden /><b>{buffer}</b>Travel Buffer</li><li><i data-part="second" aria-hidden /><b>{extra}</b>Plus per Drive</li></ul>
    </GraphicFrame>
  );
}

function ArrivalBuffer({ windowHours, percent, atLeast, atMost }: Record<"windowHours" | "percent" | "atLeast" | "atMost", number | null>) {
  const title = "Arrival Buffer";
  if (windowHours === null || percent === null || atLeast === null || atMost === null) return <GraphicFrame title={title} empty />;
  const { line, told, planned, kept, start, end } = exampleArrival(windowHours, { percent, atLeast, atMost });
  return (
    <GraphicFrame title={title} lead={line}>
      <div className={styles.arrival}>
        <span>Customer Is Told</span><div><b style={{ width: "100%" }}>{told}</b></div>
        <span>Visit Is Planned</span><div><b data-planned style={{ width: `${100 - kept}%` }}><span>{planned}</span></b>{kept > 0 && <b data-kept aria-hidden style={{ width: `${kept}%` }} />}</div>
        <span /><div className={styles.scale} aria-hidden><span style={{ left: 0 }}>{start}</span><span style={{ left: "100%" }}>{end}</span></div>
      </div>
    </GraphicFrame>
  );
}
