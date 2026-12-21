import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import styles from "@/app/dispatch/dispatch.module.css";
import { shortDate } from "@/app/dispatch/format";
import CancelOvernightRun from "@/app/components/CancelOvernightRun";
import type { ActiveRun } from "@/lib/overnightCore";
import { toReview, weekGroups, type OvernightReview, type ReviewDay, type ReviewStatus } from "@/lib/overnightReviewCore";

/** How each status reads in the column: its mark, its line under the date, and the tone of both. */
const LOOK: Record<ReviewStatus, { mark: string; tone: string; label: (day: ReviewDay) => string }> = {
  WAITING: { mark: "", tone: "waiting", label: day => day.changeCount === null ? "Plan to Review" : `${day.changeCount} change${day.changeCount === 1 ? "" : "s"} to review` },
  OUT_OF_DATE: { mark: "!", tone: "warn", label: () => "Out of Date" },
  APPROVED: { mark: "✓", tone: "good", label: () => "Approved" },
  DENIED: { mark: "×", tone: "muted", label: () => "Denied" },
  REFUSED: { mark: "!", tone: "warn", label: () => "Not Applied" },
  NO_BETTER_PLAN: { mark: "–", tone: "quiet", label: () => "No Better Plan" },
  SKIPPED: { mark: "–", tone: "quiet", label: () => "Skipped" },
  FAILED: { mark: "!", tone: "bad", label: () => "Failed" },
};

/** What a run still waiting or running is doing, said only while it can be cancelled. */
function activeCaption(run: ActiveRun, timezone: string): string {
  if (run.status === "QUEUED") return run.workerSilent ? "Run waiting, but no overnight worker is running" : "Run waiting to start";
  if (run.startedAt === null) throw new Error("A running overnight run has no start time");
  const time = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(run.startedAt));
  return `Running since ${time}`;
}

/**
 * When the listed run made its plans, said always so last night's plans are told apart from older ones. A run that was
 * cancelled or stopped before it finished says so, as some of its days may be missing.
 */
function madeCaption(review: OvernightReview, timezone: string): ReactNode {
  if (review.startedAt === null) throw new Error(`Overnight run ${review.runId} has days but no start time`);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    .format(new Date(review.startedAt));
  const ending = review.status === "CANCELLED" ? ", cancelled" : review.status === "ABANDONED" ? ", stopped early" : "";
  // The moment stays on one line; only an ending may wrap below it.
  return <><span className={styles.madeAt}>{time}</span>{ending}</>;
}

/**
 * The days of the latest overnight run in this metro, grouped by week, beside the plan panel: each opens its day on the
 * board, and shows whether its plan waits for a dispatcher or what became of it. A line under the title says when the
 * plans were made. Approve all applies every waiting plan.
 * A run still waiting or running can be cancelled here, also before it has days in this metro; the days of the latest
 * run that has some stay for review meanwhile. The column folds to a narrow strip once every plan is decided, and a
 * dispatcher may fold or open it by hand (lib/overnightReviewCore.ts columnFolded).
 */
export default function OvernightDays({ review, activeRun, today, date, metroId, timezone, approving, onApproveAll, onCancelled, onCancelRefused, folded, onFold }: {
  /** The latest run with days in this metro; null when only `activeRun` has anything to show. */
  review: OvernightReview | null;
  activeRun: ActiveRun | null;
  today: string; date: string; metroId: string; timezone: string;
  /** How far an Approve all has got, or null when none is running. */
  approving: { done: number; of: number } | null;
  onApproveAll: () => void;
  onCancelled: (message: string) => void;
  onCancelRefused: (message: string) => void;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  if (folded) return <nav id="overnight-days" className={styles.overnightDays} data-folded="" aria-labelledby="overnight-heading">
    <h2 id="overnight-heading" className={styles.visuallyHidden}>Overnight Plans</h2>
    <button type="button" className={styles.overnightFold} onClick={() => onFold(false)} aria-expanded={false} aria-controls="overnight-days"
      aria-label="Show overnight plans" title="Show overnight plans">
      <ChevronRight size={14} aria-hidden /><span className={styles.overnightFoldLabel} aria-hidden="true">Overnight Plans</span></button>
  </nav>;
  const waiting = review === null ? 0 : toReview(review.days).length;
  return <nav id="overnight-days" className={styles.overnightDays} aria-labelledby="overnight-heading">
    <div className={styles.overnightHead}>
      <div className={styles.overnightTitle}>
        <h2 id="overnight-heading">Overnight Plans</h2>
        <button type="button" className={styles.overnightFold} onClick={() => onFold(true)} aria-expanded={true} aria-controls="overnight-days"
          aria-label="Hide overnight plans" title="Hide overnight plans"><ChevronLeft size={14} aria-hidden /></button>
      </div>
      {/* The listed run still running says only that; its own start time is the same moment. */}
      {review !== null && review.runId !== activeRun?.runId && <p className={styles.caption} title="When these plans were made">{madeCaption(review, timezone)}</p>}
      {activeRun !== null && <p className={styles.caption}>{activeCaption(activeRun, timezone)}</p>}
      {activeRun !== null && <div className={styles.overnightCancel}>
        <CancelOvernightRun key={activeRun.runId} runId={activeRun.runId} buttonClass={`${styles.secondaryButton} ${styles.wide}`}
          confirmButtonClass={`${styles.primaryButton} ${styles.wide}`} questionClass={styles.overnightCancelQuestion}
          onDone={onCancelled} onError={onCancelRefused} />
      </div>}
    </div>
    <div className={styles.overnightList}>
      {review !== null && weekGroups(review.days, today).map(group => <section key={group.label} aria-label={group.label} className={styles.overnightWeek}>
        <h3 className={styles.overnightWeekLabel}>{group.label}</h3>
        <ul>
          {group.days.map(day => {
            const look = LOOK[day.status];
            const label = look.label(day);
            return <li key={day.serviceDate}>
              <Link href={`/work-orders/optimize?metroId=${encodeURIComponent(metroId)}&date=${day.serviceDate}`} className={styles.overnightDay}
                aria-current={day.serviceDate === date ? "date" : undefined} data-tone={look.tone} title={day.message ?? undefined}>
                <span className={styles.overnightMark} aria-hidden="true">{look.mark}</span>
                <span className={styles.overnightText}><strong>{shortDate(day.serviceDate)}</strong><small>{label}</small></span>
              </Link>
            </li>;
          })}
        </ul>
      </section>)}
    </div>
    {waiting > 0 && <button type="button" className={`${styles.secondaryButton} ${styles.wide}`} onClick={onApproveAll} disabled={approving !== null}>
      {approving === null ? `Approve All ${waiting}` : `Approving ${approving.done + 1} of ${approving.of}...`}</button>}
  </nav>;
}
