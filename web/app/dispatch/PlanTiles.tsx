import styles from "@/app/dispatch/dispatch.module.css";
import { formatDelta, formatDollars, formatDuration, formatMiles } from "@/lib/planDiff";

/** One number in the plan's figures: known, still loading, or unavailable with the reason. Never a stand-in zero. */
export type Metric = { state: "known"; value: number } | { state: "loading" } | { state: "unavailable"; reason: string };
export type PlanMetrics = { costCents: Metric; seconds: Metric; meters: Metric };

const ROWS: Array<{ key: keyof PlanMetrics; label: string; short: string; format: (value: number) => string }> = [
  { key: "costCents", label: "Estimated cost", short: "Est. cost", format: formatDollars },
  { key: "seconds", label: "Drive time", short: "Drive time", format: formatDuration },
  { key: "meters", label: "Distance", short: "Distance", format: formatMiles },
];

function Value({ metric, format }: { metric: Metric; format: (value: number) => string }) {
  if (metric.state === "known") return <span className={styles.metricValue}>{format(metric.value)}</span>;
  if (metric.state === "loading") return <span className={styles.metricPending}>Loading</span>;
  return <span className={styles.metricPending} title={metric.reason}>Unavailable</span>;
}

/**
 * Cost, drive time and distance of the current plan, or of the current plan struck through beside the optimized one
 * with the difference, one figure to a row so the side panel keeps its height for the plan's changes.
 */
export default function PlanTiles({ current, optimized }: { current: PlanMetrics; optimized: PlanMetrics | null }) {
  return <div className={styles.metricRows}>
    {ROWS.map(({ key, label, short, format }) => {
      const before = current[key], after = optimized?.[key];
      const delta = before.state === "known" && after?.state === "known" ? after.value - before.value : null;
      return <div className={styles.metricRow} key={key} role="group" aria-label={label}>
        <span className={styles.eyebrow} aria-hidden="true">{short}</span>
        {after === undefined ? <>
          <span className={styles.visuallyHidden}>Current plan</span>
          <Value metric={before} format={format} />
        </> : <>
          {before.state === "known" && <span className={styles.metricBefore}><span className={styles.visuallyHidden}>Current plan </span>{format(before.value)}</span>}
          <Value metric={after} format={format} />
          {delta !== null && <span className={delta < 0 ? styles.deltaGood : styles.deltaNeutral}>{formatDelta(key, delta)}</span>}
        </>}
      </div>;
    })}
  </div>;
}
