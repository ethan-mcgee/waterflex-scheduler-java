import Link from "next/link";
import styles from "@/app/dispatch/dispatch.module.css";
import { shortDate } from "@/app/dispatch/format";
import { toReview, weekGroups, type OvernightReview, type ReviewDay, type ReviewStatus } from "@/lib/overnightReviewCore";

/** How each status reads in the column: its mark, its line under the date, and the tone of both. */
const LOOK: Record<ReviewStatus, { mark: string; tone: string; label: (day: ReviewDay) => string }> = {
  WAITING: { mark: "", tone: "waiting", label: day => day.changeCount === null ? "Plan to review" : `${day.changeCount} change${day.changeCount === 1 ? "" : "s"} to review` },
  OUT_OF_DATE: { mark: "!", tone: "warn", label: () => "Out of date" },
  APPROVED: { mark: "✓", tone: "good", label: () => "Approved" },
  DENIED: { mark: "×", tone: "muted", label: () => "Denied" },
  REFUSED: { mark: "!", tone: "warn", label: () => "Not applied" },
  NO_BETTER_PLAN: { mark: "–", tone: "quiet", label: () => "No better plan" },
  SKIPPED: { mark: "–", tone: "quiet", label: () => "Skipped" },
  FAILED: { mark: "!", tone: "bad", label: () => "Failed" },
};

function runCaption(review: OvernightReview, timezone: string): string {
  const time = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  if (review.status === "QUEUED" || review.startedAt === null) return "Run waiting to start";
  if (review.status === "RUNNING") return `Running since ${time(review.startedAt)}`;
  if (review.status === "ABANDONED") return `Run ${time(review.startedAt)}, stopped early`;
  return `Run ${time(review.startedAt)}`;
}

/**
 * The days of the latest overnight run in this metro, grouped by week, beside the plan panel: each opens its day on the
 * board, and shows whether its plan waits for a dispatcher or what became of it. Approve all applies every waiting plan.
 */
export default function OvernightDays({ review, today, date, metroId, timezone, approving, onApproveAll }: {
  review: OvernightReview; today: string; date: string; metroId: string; timezone: string;
  /** How far an Approve all has got, or null when none is running. */
  approving: { done: number; of: number } | null;
  onApproveAll: () => void;
}) {
  const waiting = toReview(review.days).length;
  return <nav className={styles.overnightDays} aria-labelledby="overnight-heading">
    <div className={styles.overnightHead}>
      <h2 id="overnight-heading">Overnight plans</h2>
      <p className={styles.caption}>{runCaption(review, timezone)}</p>
      <p className={styles.caption}>{waiting === 0 ? "Nothing left to review" : `${waiting} to review`}</p>
    </div>
    <div className={styles.overnightList}>
      {weekGroups(review.days, today).map(group => <section key={group.label} aria-label={group.label} className={styles.overnightWeek}>
        <h3 className={styles.overnightWeekLabel}>{group.label} <span>{group.days.length}</span></h3>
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
      {approving === null ? `Approve all ${waiting}` : `Approving ${approving.done + 1} of ${approving.of}...`}</button>}
  </nav>;
}
