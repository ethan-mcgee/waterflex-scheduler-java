import type { ReactNode } from "react";
import styles from "@/app/dispatch/dispatch.module.css";
import type { ApiProposal } from "@/app/dispatch/ApiProposalReview";
import PlanTiles, { type PlanMetrics } from "@/app/dispatch/PlanTiles";
import ProgressSteps, { type RunStep } from "@/app/dispatch/ProgressSteps";
import { shortDate } from "@/app/dispatch/format";
import type { CostProof } from "@/lib/planDiff";

export type Phase =
  | { kind: "ready" }
  | { kind: "running"; step: RunStep; startedAt: number; proposal: ApiProposal | null }
  | { kind: "result"; proposal: ApiProposal };

/** Where the board's day stands among the overnight plans to review: its place, and the next day waiting. */
export type ReviewPlace = { position: { index: number; of: number } | null; next: string | null; left: number };

const ROUTE_ICON = <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="19" r="3" /><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" /><circle cx="18" cy="5" r="3" /></svg>;
const CHECK_ICON = <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>;
const X_ICON = <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg>;
const ARROW_ICON = <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>;

const overnight = (proposal: ApiProposal) => proposal.overnightRunId !== null;

/** The verdict at the top of the result, from the scheduler's decision and what has happened to the proposal since. */
function verdict(proposal: ApiProposal): { pill: string; tone: string | undefined; headline: string } {
  const plan = overnight(proposal) ? "Overnight Plan" : "Optimized Plan";
  if (proposal.state === "COMMITTED") return overnight(proposal)
    ? { pill: "Approved", tone: styles.pill_solid, headline: "Overnight Plan Approved" }
    : { pill: "Applied", tone: styles.pill_good, headline: "The optimized plan is live" };
  if (proposal.state === "DENIED") return { pill: "Denied", tone: styles.pill_neutral, headline: `${plan} Denied` };
  if (proposal.state === "REFUSED") return { pill: "Cannot Be Applied", tone: styles.pill_warn, headline: proposal.refusal ?? "This proposal can no longer be applied" };
  if (proposal.decision === "IMPROVED") return { pill: "Improved", tone: styles.pill_good, headline: overnight(proposal) ? "Overnight Plan Ready to Review" : "Optimized Plan Ready to Review" };
  // A plan that is only no better is rejected by the policy too, and the code before the reason's first colon says so.
  if (proposal.decision === "NO_IMPROVEMENT" || proposal.reason.split(":")[0] === "NO_POLICY_IMPROVEMENT")
    return { pill: "No Improvement", tone: styles.pill_neutral, headline: "Your current plan is already the best found" };
  return { pill: "Rejected by Policy", tone: styles.pill_warn, headline: "The optimized plan was not accepted" };
}

type Props = {
  phase: Phase;
  timezone: string;
  current: PlanMetrics;
  optimized: PlanMetrics | null;
  /** What the scheduler proved about the cost of the plan shown; null when it proved nothing, or the day may have changed since. */
  proof: CostProof | null;
  searchSeconds: number | null;
  /** Why optimizing is blocked, one entry per problem; any entry disables the button. */
  blockers: ReactNode[];
  /** Days the scheduler will leave out; optimizing still runs. */
  warnings: string[];
  commitBlockedReason: string | null;
  committing: boolean;
  denying: boolean;
  /** The current plan's routes, shown before a run and while it runs. */
  routes: ReactNode;
  /** The plan's changes, shown with an improved result; null when there are none to show. */
  changes: ReactNode;
  /** The day's place among the overnight plans; null when no overnight run covers the metro. */
  review: ReviewPlace | null;
  /**
   * The overnight plan on screen is out of date: its day changed after it was made, so it cannot be approved. The panel
   * then shows the current plan only, without the plan's figures or changes; a warning in the corner says to optimize
   * the day again.
   */
  outOfDate: boolean;
  onOptimize: () => void;
  onDiscard: () => void;
  onCommit: () => void;
  onDeny: () => void;
  /** Opens another day of the overnight review. */
  onReview: (date: string) => void;
  /** Stops the running optimization; null when there is nothing to cancel. */
  onCancel: (() => void) | null;
  cancelling: boolean;
};

function Notices({ blockers, warnings }: { blockers: ReactNode[]; warnings: string[] }) {
  if (blockers.length === 0 && warnings.length === 0) return null;
  return <ul className={styles.notices}>
    {blockers.map((item, index) => <li key={`b${index}`} className={styles.noticeBlocked}>{item}</li>)}
    {warnings.map(item => <li key={item} className={styles.noticeWarning}>{item}</li>)}
  </ul>;
}

/** After a day is decided: on to the next day waiting, else optimizing this one again. */
function NextStep({ review, onReview, again }: { review: ReviewPlace | null; onReview: (date: string) => void; again: ReactNode }) {
  if (review === null || review.next === null) return <div className={styles.panelFoot}>
    {review !== null && <p className={styles.reviewDone}><strong>Review Complete</strong><span>Every overnight plan in this run is decided.</span></p>}
    {again}
  </div>;
  const next = review.next;
  return <div className={styles.panelFoot}>
    <button type="button" className={`${styles.primaryButton} ${styles.wide}`} onClick={() => onReview(next)}>Review {shortDate(next)}{ARROW_ICON}</button>
    <span className={`${styles.caption} ${styles.centered}`}>{review.left} day{review.left === 1 ? "" : "s"} left to review</span>
    {again}
  </div>;
}

/**
 * The side panel of the board: ready to optimize, optimizing, or the optimizer's result. An improved plan is reviewed
 * here: an overnight plan is approved or denied, and one a dispatcher asked for is committed or discarded.
 */
export default function OptimizePanel({ phase, timezone, current, optimized, proof, searchSeconds, blockers, warnings, commitBlockedReason, committing, denying,
  routes, changes, review, outOfDate, onOptimize, onDiscard, onCommit, onDeny, onReview, onCancel, cancelling }: Props) {
  if (phase.kind === "running") return <section aria-labelledby="optimize-heading" aria-live="polite" className={styles.panel}>
    <div className={styles.panelHead}>
      <h2 id="optimize-heading">Optimizing Routes</h2>
      <ProgressSteps step={phase.step} startedAt={phase.startedAt} searchSeconds={searchSeconds} />
      <PlanTiles current={current} optimized={null} proof={null} />
    </div>
    <div className={styles.panelScroll}>{routes}</div>
    {phase.step === "optimizing" && onCancel !== null && <div className={styles.panelFoot}>
      <button type="button" className={`${styles.secondaryButton} ${styles.wide}`} onClick={onCancel} disabled={cancelling}>{cancelling ? "Cancelling..." : "Cancel"}</button>
    </div>}
  </section>;

  if (phase.kind === "ready") return <section aria-labelledby="optimize-heading" className={styles.panel}>
    <div className={styles.panelHead}>
      <h2 id="optimize-heading">Ready to Optimize</h2>
      <PlanTiles current={current} optimized={null} proof={null} />
      <Notices blockers={blockers} warnings={warnings} />
    </div>
    <div className={styles.panelScroll}>{routes}</div>
    <div className={styles.panelFoot}>
      <button type="button" className={`${styles.primaryButton} ${styles.wide}`} disabled={blockers.length > 0} onClick={onOptimize}>{ROUTE_ICON}Optimize Routes</button>
    </div>
  </section>;

  const { proposal } = phase;
  const open = proposal.decision === "IMPROVED" && proposal.state === "OPEN";
  const stale = outOfDate && open && overnight(proposal);
  const { pill, tone, headline } = stale ? { pill: "Out of Date", tone: styles.pill_warn, headline: "Overnight Plan Out of Date" } : verdict(proposal);
  const busy = committing || denying;
  const time = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  // A plan waiting for a decision needs no caption: its figures and changes say what it does. A plan that found nothing
  // better keeps the scheduler's reason, the only word on why.
  const caption = stale ? "The day changed after this plan was made. Optimize it again for a plan that can be approved."
    : proposal.state === "COMMITTED" && proposal.committedAt !== null ? `Approved ${time(proposal.committedAt)}. The new routes are live.`
    : proposal.state === "DENIED" && proposal.deniedAt !== null ? `Denied ${time(proposal.deniedAt)}. The current plan stays.`
    : open ? null
    : `${overnight(proposal) ? "Overnight proposal" : "Proposal"} made ${time(proposal.createdAt)}. ${proposal.reason}`;
  const again = <button type="button" className={`${styles.secondaryButton} ${styles.wide}`} onClick={onOptimize} disabled={busy || blockers.length > 0}>
    {ROUTE_ICON}{overnight(proposal) ? "Optimize This Day Again" : "Re-Run"}</button>;

  let foot: ReactNode;
  if (stale) {
    // Nothing here can be approved: the dispatcher optimizes the day again, or denies the plan to clear it.
    foot = <div className={styles.panelFoot}>
      <div className={styles.footRow}>
        <button type="button" className={styles.secondaryButton} onClick={onDeny} disabled={busy}>{X_ICON}{denying ? "Denying..." : "Deny"}</button>
        <button type="button" className={`${styles.primaryButton} ${styles.grow}`} onClick={onOptimize} disabled={busy || blockers.length > 0}>
          {ROUTE_ICON}Optimize This Day Again</button>
      </div>
    </div>;
  } else if (open && overnight(proposal)) {
    const place = review?.position ?? null, next = review?.next ?? null;
    foot = <div className={styles.panelFoot}>
      <div className={styles.footRow}>
        <button type="button" className={styles.secondaryButton} onClick={onDeny} disabled={busy}>{X_ICON}{denying ? "Denying..." : "Deny"}</button>
        <button type="button" className={`${styles.primaryButton} ${styles.grow}`} onClick={onCommit} disabled={busy || commitBlockedReason !== null}
          title={commitBlockedReason ?? undefined}>{CHECK_ICON}{committing ? "Approving..." : "Approve Plan"}</button>
      </div>
      {place !== null && <span className={`${styles.caption} ${styles.centered}`}>
        Day {place.index} of {place.of} to review.{next === null ? "" : ` Next is ${shortDate(next)}.`}</span>}
    </div>;
  } else if (open) {
    foot = <div className={styles.panelFoot}>
      <button type="button" className={`${styles.primaryButton} ${styles.wide}`} onClick={onCommit} disabled={busy || commitBlockedReason !== null}
        title={commitBlockedReason ?? undefined}>{CHECK_ICON}{committing ? "Committing..." : "Commit Optimized Plan"}</button>
      <div className={styles.footRow}>
        <button type="button" className={`${styles.secondaryButton} ${styles.grow}`} onClick={onOptimize} disabled={busy || blockers.length > 0}>Re-Run</button>
        <button type="button" className={`${styles.secondaryButton} ${styles.grow}`} onClick={onDiscard} disabled={busy}>Discard</button>
      </div>
    </div>;
  } else if (overnight(proposal)) {
    foot = <NextStep review={review} onReview={onReview} again={again} />;
  } else {
    foot = <div className={styles.panelFoot}>
      <div className={styles.footRow}>
        <button type="button" className={`${styles.secondaryButton} ${styles.grow}`} onClick={onOptimize} disabled={busy || blockers.length > 0}>Re-Run</button>
        <button type="button" className={`${styles.secondaryButton} ${styles.grow}`} onClick={onDiscard} disabled={busy}>{proposal.state === "COMMITTED" ? "Done" : "Discard"}</button>
      </div>
    </div>;
  }

  return <section aria-labelledby="optimize-heading" className={styles.panel}>
    <div className={styles.panelHead}>
      <div className={styles.stack}>
        <div className={styles.verdict}><span className={tone}>{pill}</span><h2 id="optimize-heading">{headline}</h2></div>
        {caption !== null && <span className={styles.caption}>{caption}</span>}
      </div>
      {/* A refusal is a notification when it happens; the panel only keeps what the dispatcher must fix first. */}
      {open && !stale && blockers.length > 0 && <p role="alert" className={styles.banner}>Resolve the problems listed below before {overnight(proposal) ? "approving" : "committing"}.</p>}
      <PlanTiles current={current} optimized={stale ? null : optimized} proof={proof} />
      <Notices blockers={blockers} warnings={warnings} />
    </div>
    {/* What Changed scrolls without a visible bar; the current routes keep theirs. */}
    {stale || changes === null ? <div className={styles.panelScroll}>{routes}</div>
      : <div className={`${styles.panelScroll} ${styles.panelScrollQuiet}`} data-changes-scroll>{changes}</div>}
    {foot}
  </section>;
}
