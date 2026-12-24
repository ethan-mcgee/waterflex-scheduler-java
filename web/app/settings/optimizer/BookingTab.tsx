import type { CSSProperties } from "react";
import { Plus } from "lucide-react";
import { ChoiceField } from "@/app/portal/ui/fields";
import { MAX_OFFERS, MAX_WINDOW_HOURS } from "@/lib/clientSettings";
import { HORIZON_MODES, type HorizonMode } from "@/lib/bookingHorizonCore";
import { bookingProblem, changedBooking, HORIZON_LABELS, shownNumber, unitOf, wasText, type BookingDraft, type BookingKey, type NumberKey } from "@/lib/optimizerDraftCore";
import { exampleCalendar, exampleOffers, exampleStrips, OFFER_SCALE, offersLine, type ExampleCalendar, type ExampleDate, type ExampleHorizon, type ExampleStrip } from "@/lib/optimizerExamplesCore";
import { GraphicFrame } from "./GraphicFrame";
import { DYNAMIC_HELP, FIXED_HELP, OFFERS_HELP } from "./helpTexts";
import { ChoiceCard, FieldRow, NumberField, SectionHead } from "./SettingParts";
import styles from "./optimizer.module.css";

const upTo = (most: number) => Array.from({ length: most }, (_, index) => String(index + 1));
const OFFER_OPTIONS = upTo(MAX_OFFERS).map(value => ({ value, label: value }));
const WINDOW_OPTIONS = upTo(MAX_WINDOW_HOURS).map(value => ({ value, label: `${value} ${unitOf("windowHours", value)}` }));

const HORIZON_NOTES: Readonly<Record<HorizonMode, string>> = { FIXED: "Always opens the same number of days.", DYNAMIC: "Opens a few days past the last booked-out one." };

/** The four kinds of day the cards and the calendar color, in the order of the key. */
const KINDS = [{ kind: "booked", name: "Booked Out" }, { kind: "open", name: "Open to Book" }, { kind: "added", name: "Added by Dynamic" }, { kind: "later", name: "Not Open Yet" }] as const;
const kindName = (kind: ExampleDate["kind"]) => KINDS.find(known => known.kind === kind)?.name;

/** What a search offers and how far ahead customers can book. `first` is a client that has no settings to compare with. */
export default function BookingTab({ draft, saved, first, today, onChange }: {
  draft: BookingDraft; saved: BookingDraft; first: boolean;
  /** The date where the client is, which the example calendar starts from; null until it is known. */
  today: string | null; onChange: (changed: Partial<BookingDraft>) => void;
}) {
  const changed = first ? [] : changedBooking(draft, saved), problem = bookingProblem(draft, first), mode = draft.horizonMode;
  const has = (key: BookingKey) => changed.includes(key);
  const shown = (key: NumberKey & BookingKey) => shownNumber(key, draft[key], saved[key]);
  const offers = shown("offerLimit"), hours = shown("windowHours"), weekdays = shown("bookingHorizonWeekdays");
  const horizon = (of: HorizonMode): ExampleHorizon | null => weekdays === null ? null
    : { mode: of, weekdays, leadWeekdays: shown("horizonLeadWeekdays"), fullPercent: shown("horizonFullPercent") };
  const chosen = mode === "" ? null : horizon(mode), calendar = chosen === null || today === null ? null : exampleCalendar(today, chosen);
  const number = (field: NumberKey & BookingKey) => <NumberField field={field} mode={mode} text={draft[field]} saved={saved[field]} changed={has(field)} invalid={problem?.key === field}
    onChange={text => onChange({ [field]: text })} />;
  return <>
    <section className={styles.section} aria-label="Offers">
      <div className={styles.form}>
        <SectionHead help={OFFERS_HELP} />
        <FieldRow columns={3}>
          <ChoiceField label="Offers per Search" value={draft.offerLimit} options={OFFER_OPTIONS} changed={has("offerLimit")} was={has("offerLimit") ? wasText("offerLimit", saved.offerLimit) : null}
            onChange={offerLimit => onChange({ offerLimit })} />
          <ChoiceField label="Arrival Window" value={draft.windowHours} options={WINDOW_OPTIONS} changed={has("windowHours")} was={has("windowHours") ? wasText("windowHours", saved.windowHours) : null}
            onChange={windowHours => onChange({ windowHours })} />
          {number("regularWindowThreshold")}
        </FieldRow>
      </div>
      <div className={styles.shown}><Offers offers={offers} hours={hours} /></div>
    </section>
    <section className={styles.section} aria-label="Booking Horizon">
      <div className={styles.form}>
        <SectionHead help={mode === "DYNAMIC" ? DYNAMIC_HELP : FIXED_HELP} />
        <div className={styles.choices} role="radiogroup" aria-label="Booking Horizon">
          {HORIZON_MODES.map(of => {
            const example = first ? null : horizon(of);
            return <ChoiceCard key={of} name="horizonMode" label={HORIZON_LABELS[of]} note={HORIZON_NOTES[of]} checked={mode === of} onChoose={() => onChange({ horizonMode: of })}
              was={mode === of && has("horizonMode") && saved.horizonMode !== "" ? `Was ${HORIZON_LABELS[saved.horizonMode]}` : null}>{example !== null && <Strips strips={exampleStrips(example)} />}</ChoiceCard>;
          })}
        </div>
        <ul className={styles.key}>{KINDS.map(({ kind, name }) => <li key={kind}><i data-kind={kind} />{name}</li>)}</ul>
        {mode !== "" && <FieldRow columns={3}>
          {mode === "DYNAMIC" && <>{number("horizonFullPercent")}{number("horizonLeadWeekdays")}</>}
          {number("bookingHorizonWeekdays")}
        </FieldRow>}
      </div>
      <div className={styles.shown}>
        <GraphicFrame title="How Far Ahead Customers Can Book" lead={calendar?.line} empty={calendar === null && today !== null}>{calendar !== null && <Calendar calendar={calendar} />}</GraphicFrame>
      </div>
    </section>
  </>;
}

/** Arrival windows a customer might be offered. The frame has room for four, so choosing fewer moves nothing. */
function Offers({ offers, hours }: { offers: number | null; hours: number | null }) {
  if (offers === null || hours === null) return <GraphicFrame title="What a Search Offers" empty />;
  return (
    <GraphicFrame title="What a Search Offers" lead={offersLine(offers, hours)}>
      <div className={styles.offers} data-offers>
        {exampleOffers(offers, hours).map(offer => <div key={offer.name}><span>{offer.name}</span><div><b data-beside={offer.beside ?? undefined} style={{ left: `${offer.left}%`, width: `calc(${offer.width}% - 2px)` }}><span>{offer.hours}</span></b></div></div>)}
        <div aria-hidden><span /><div className={styles.scale}>{OFFER_SCALE.map(mark => <span key={mark.text} style={{ left: `${mark.at}%` }}>{mark.text}</span>)}</div></div>
      </div>
    </GraphicFrame>
  );
}

/** What a horizon opens on a quiet, a steady and a busy schedule. A rule not chosen yet keeps the room, and says nothing. */
function Strips({ strips }: { strips: readonly ExampleStrip[] }) {
  return (
    <span className={styles.strips}>
      {strips.map(({ name, days, boxes }) => <span key={name}>
        <strong>{name}</strong>
        <span aria-hidden style={{ gridTemplateColumns: `repeat(${boxes.length}, minmax(0, 1fr))` }}>{boxes.map((kind, index) => <i key={index} data-kind={kind} />)}</span>
        <small>{days ?? "\u00a0"}</small>
      </span>)}
    </span>
  );
}

const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** The added days pop in one after another. */
const popsIn = (added: number): CSSProperties & Record<"--in", string> => ({ "--in": `${(added - 1) * 90}ms` });

function Calendar({ calendar }: { calendar: ExampleCalendar }) {
  return (
    <div className={styles.calendar} role="table" aria-label="Example calendar" data-example-calendar>
      <div className={styles.weekNames} role="row">{WEEK.map(name => <span key={name} role="columnheader">{name}</span>)}</div>
      {calendar.weeks.map(week => <div key={week[0]?.date} className={styles.week} role="row">
        {week.map(({ date, day, today, kind, percent, added }) => <div key={date} role="cell" data-kind={kind} data-date={date}>
          <span className={styles.dayHead}>{today ? <Today day={day} /> : <span>{day}</span>}{percent !== null && <small>{percent}%</small>}</span>
          {kindName(kind) !== undefined && <span className="sr-only">{kindName(kind)}</span>}
          {added > 0 && <span className={styles.added} style={popsIn(added)} aria-hidden><Plus size={14} /></span>}
        </div>)}
      </div>)}
    </div>
  );
}

/**
 * Today's number in its circle. One drawing rather than a number in a round box: a browser rounds a box and its text to
 * whole pixels separately, which left the number off center at some screen scalings.
 */
function Today({ day }: { day: number }) {
  return <>
    <svg className={styles.today} width="22" height="22" viewBox="0 0 22 22" aria-hidden data-today><circle cx="11" cy="11" r="11" /><text x="11" y="11" dy="0.35em" textAnchor="middle">{day}</text></svg>
    <span className="sr-only">{day}, today</span>
  </>;
}
