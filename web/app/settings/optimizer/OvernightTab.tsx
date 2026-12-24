import { useMemo } from "react";
import { Button } from "@/app/portal/ui";
import { ConfirmPopup } from "@/app/portal/ui/ConfirmPopup";
import { InputField } from "@/app/portal/ui/fields";
import { runExample } from "@/lib/overnightDraftCore";
import { OVERNIGHT_HELP } from "./helpTexts";
import { RunProgress, RunSteps } from "./RunGraphic";
import { OnOff, SectionHead } from "./SettingParts";
import type { OvernightSettings } from "./useOvernightSettings";
import shared from "./optimizer.module.css";
import styles from "./overnight.module.css";

/** When the overnight run starts, by itself or now, beside what a run does or how the one that is going stands. */
export default function OvernightTab({ overnight: { schedule, run }, now, zone, zoneName, searchSeconds }: {
  overnight: OvernightSettings;
  /** When the page was read, and the client's time zone with its name, such as "Central Time". */
  now: string; zone: string; zoneName: string; searchSeconds: number;
}) {
  const { values, saved, changed } = schedule, off = !values.enabled, example = useMemo(() => runExample(values, saved, new Date(now), zone), [values, saved, now, zone]);
  const { shown, phase, active, asking } = run, optimized = shown !== null && shown.days.some(day => day.outcome === "PROPOSED");
  return (
    <section className={shared.section} aria-label="Overnight Run">
      <div className={shared.form}>
        <SectionHead help={OVERNIGHT_HELP} />
        <OnOff label="Run Every Night" note={off ? "Off. A run starts only with Run Now." : `Once a night, in ${zoneName}.`} checked={values.enabled} onChange={enabled => schedule.change({ enabled })} />
        <div className={styles.when}>
          <div><InputField label="Run Time" value={off ? saved.at : values.at} onChange={at => schedule.change({ at })} disabled={off} changed={!off && changed.includes("at")} was={!off && changed.includes("at") ? `Was ${saved.at}` : null}
            invalid={schedule.problem !== null} /></div>
          {!active && <span>or</span>}
          <ConfirmPopup title="Cancel This Run?" text={optimized ? "Days already optimized stay for review." : "No days have been optimized yet."} keep="Keep Running" go="Cancel Run" going={asking === "cancelling" ? "Cancelling" : null}
            asked={active} onGo={() => shown === null ? Promise.resolve(true) : run.cancel(shown)}>
            {/* One button through the whole run, so the keyboard keeps its place when it changes. */}
            {popup => <Button variant="outlined" opens={active ? popup : undefined} busy={asking === "starting"} onClick={active ? undefined : run.start}>{active ? "Cancel Run" : asking === "starting" ? "Starting" : "Run Now"}</Button>}
          </ConfirmPopup>
        </div>
        <p className={styles.refused} role="alert">{run.refused}</p>
      </div>
      <div className={`${shared.shown} ${styles.shown}`}>
        <RunSteps example={example} covered={phase !== null} />
        {shown !== null && phase !== null && <RunProgress key={shown.runId} run={shown} phase={phase} lost={run.lost} searchSeconds={searchSeconds} onClose={run.close} />}
      </div>
    </section>
  );
}
