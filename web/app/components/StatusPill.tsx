import styles from "./ui.module.css";

const VARIANTS: Record<string, { className: string; label: string }> = {
  PENDING: { className: styles.pillWarning ?? "", label: "Pending" },
  ANALYZING: { className: styles.pillWarning ?? "", label: "Analyzing" },
  NEEDS_COORDINATION: { className: styles.pillWarning ?? "", label: "Needs Coordination" },
  READY: { className: styles.pillBrand ?? "", label: "Ready for Review" },
  APPROVED: { className: styles.pillSuccess ?? "", label: "Approved" },
  DENIED: { className: styles.pillNeutral ?? "", label: "Denied" },
  REMOVED: { className: styles.pillNeutral ?? "", label: "Removed" },
};

/** A status as the portal words it, where it is told without its pill. */
export function statusLabel(status: string): string {
  return VARIANTS[status]?.label ?? status;
}

export default function StatusPill({ status }: { status: string }) {
  return <span className={`${styles.pill} ${VARIANTS[status]?.className ?? styles.pillNeutral ?? ""}`}>{statusLabel(status)}</span>;
}
