import { InputField } from "@/app/portal/ui/fields";
import { Switch } from "@/app/portal/ui/Switch";
import { INITIAL_LUNCH_RULE, LUNCH_ORDERS, type LunchOrder } from "@/lib/lunchBreak";
import { changedLunch, lunchInEffect, lunchProblem, lunchRuleOf, lunchWasText, ORDER_LABELS, type LunchDraft, type LunchKey } from "@/lib/lunchDraftCore";
import { LunchRoutes, LunchWindow } from "./LunchGraphics";
import { LUNCH_ROUTE_HELP, LUNCH_WINDOW_HELP } from "./helpTexts";
import { ChoiceCard, FieldRow, SectionHead } from "./SettingParts";
import styles from "./lunch.module.css";

const ORDER_NOTES: Readonly<Record<LunchOrder, string>> = { LUNCH_THEN_DRIVE: "Eats at the customer just finished.", DRIVE_THEN_LUNCH: "Eats at the next customer, before the visit." };

/** When a lunch can be and where on a route it is taken. While lunch is off only its switch can be used. */
export default function LunchTab({ draft, saved, onChange }: { draft: LunchDraft; saved: LunchDraft; onChange: (changed: Partial<LunchDraft>) => void }) {
  const shown = lunchInEffect(draft, saved), changed = changedLunch(draft, saved), problem = lunchProblem(draft), off = !draft.enabled;
  // The examples follow what is typed once it makes a rule, and show the saved one until then.
  const saves = lunchRuleOf(saved, saved) ?? INITIAL_LUNCH_RULE, rule = lunchRuleOf(draft, saved) ?? { ...saves, enabled: shown.enabled, order: shown.order };
  const was = (key: Exclude<LunchKey, "enabled">) => changed.includes(key) ? lunchWasText(key, saved) : null;
  const field = (key: "durationMinutes" | "earliestStart" | "latestEnd", label: string, unit?: string) => <InputField label={label} value={shown[key]} onChange={text => onChange({ [key]: text })} disabled={off}
    inputMode={unit === undefined ? undefined : "numeric"} unit={unit} changed={changed.includes(key)} was={was(key)} invalid={problem?.key === key} />;
  return (
    <div className={styles.sections}>
      <section aria-label="Lunch Window">
        <div className={styles.form}>
          <SectionHead help={LUNCH_WINDOW_HELP} />
          <div className={styles.onOff}>
            <div><strong>Lunch Break</strong><small id="lunch-on-off">{off ? "Off. No lunch is planned." : "One unpaid lunch on each shift."}</small></div>
            <Switch label="Lunch Break" describedBy="lunch-on-off" checked={draft.enabled} onChange={enabled => onChange({ enabled })} />
          </div>
          <FieldRow columns={3}>{field("durationMinutes", "Lunch Length", "min")}{field("earliestStart", "Earliest Start")}{field("latestEnd", "Latest End")}</FieldRow>
        </div>
        <div className={styles.shown}><LunchWindow rule={rule} /></div>
      </section>
      <section aria-label="Lunch on the Route">
        <div className={styles.form}>
          <SectionHead help={LUNCH_ROUTE_HELP} />
          <div className={styles.orders} role="radiogroup" aria-label="Lunch on the Route">
            {LUNCH_ORDERS.map(order => <ChoiceCard key={order} name="lunchOrder" label={ORDER_LABELS[order]} note={ORDER_NOTES[order]} checked={shown.order === order} disabled={off}
              was={shown.order === order ? was("order") : null} onChoose={() => onChange({ order })} />)}
          </div>
        </div>
        <div className={styles.shown}><LunchRoutes rule={rule} /></div>
      </section>
    </div>
  );
}
