import { Fragment } from "react";
import styles from "@/app/dispatch/dispatch.module.css";
import { formatDelta, formatDollars, formatDuration, formatMiles, savingsLeft, type CostProof } from "@/lib/planDiff";

/**
 * One number in the plan's figures: known, with a sentence about it if there is more to say; still loading; or
 * unavailable with the reason. Never a stand-in zero.
 */
export type Metric = { state: "known"; value: number; detail?: string } | { state: "loading" } | { state: "unavailable"; reason: string };
export type PlanMetrics = { costCents: Metric; seconds: Metric; meters: Metric;
  /** How much of their working time the busiest technician works, in percent; null when the scheduler does not say. */
  busiest: Metric | null };

const ROWS: Array<{ key: keyof PlanMetrics; label: string; short: string; format: (value: number) => string }> = [
  { key: "costCents", label: "Estimated Cost", short: "Est. Cost", format: formatDollars },
  { key: "seconds", label: "Drive Time", short: "Drive Time", format: formatDuration },
  { key: "meters", label: "Distance", short: "Distance", format: formatMiles },
  { key: "busiest", label: "Busiest Technician", short: "Busiest Tech", format: percent => `${percent}%` },
];
const UNSAID: Metric = { state: "unavailable", reason: "The scheduler did not say how busy each technician is in this plan." };

function Value({ metric, format }: { metric: Metric; format: (value: number) => string }) {
  if (metric.state === "known") return <span className={styles.metricValue} title={metric.detail}>{format(metric.value)}
    {metric.detail !== undefined && <span className={styles.visuallyHidden}> {metric.detail}</span>}</span>;
  if (metric.state === "loading") return <span className={styles.metricPending}>Loading</span>;
  return <span className={styles.metricPending} title={metric.reason}>Unavailable</span>;
}

/**
 * How much another plan could still save at most, for a plan that the scheduler compared with the cheapest possible one.
 * The proof is about the plans that the scheduler may choose: they need no overtime and cut no arrival closer.
 */
function SavingsLeft({ proof }: { proof: CostProof }) {
  const lowest = formatDollars(Math.floor(proof.lowestCents / 100) * 100);
  const detail = proof.costCents === proof.lowestCents ? "No plan that keeps to the rules can cost less."
    : `No plan that keeps to the rules can cost less than ${lowest}. Sharing the work evenly can be part of the difference.`;
  return <div className={styles.metricRow} role="group" aria-label="Savings Left">
    <span className={styles.eyebrow} aria-hidden="true">Savings Left</span>
    <span className={styles.metricValue} title={detail}>{savingsLeft(proof)}<span className={styles.visuallyHidden}> {detail}</span></span>
  </div>;
}

/**
 * Cost, drive time, distance and busiest technician of the current plan, or of the current plan struck through beside
 * the optimized one with the difference, one figure to a row so the side panel keeps its height for the plan's changes.
 * With a proof, the cost is followed by what could still be saved.
 */
export default function PlanTiles({ current, optimized, proof }: { current: PlanMetrics; optimized: PlanMetrics | null; proof: CostProof | null }) {
  return <div className={styles.metricRows}>
    {ROWS.map(({ key, label, short, format }) => {
      if (current[key] === null && (optimized === null || optimized[key] === null)) return null;
      const before = current[key] ?? UNSAID, after = optimized === null ? undefined : optimized[key] ?? UNSAID;
      const delta = before.state === "known" && after?.state === "known" ? after.value - before.value : null;
      return <Fragment key={key}>
        <div className={styles.metricRow} role="group" aria-label={label}>
          <span className={styles.eyebrow} aria-hidden="true">{short}</span>
          {after === undefined ? <>
            <span className={styles.visuallyHidden}>Current plan</span>
            <Value metric={before} format={format} />
          </> : <>
            {before.state === "known" && <span className={styles.metricBefore} title={before.detail}><span className={styles.visuallyHidden}>Current plan </span>{format(before.value)}</span>}
            <Value metric={after} format={format} />
            {delta !== null && <span className={delta < 0 ? styles.deltaGood : styles.deltaNeutral}>{formatDelta(key, delta)}</span>}
          </>}
        </div>
        {key === "costCents" && proof !== null && <SavingsLeft proof={proof} />}
      </Fragment>;
    })}
  </div>;
}
