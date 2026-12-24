/**
 * The portal's building blocks, drawn after the developers' Material-like design: pill buttons, outlined
 * fields with floating labels, a segmented view toggle, chips, type tags and status icons.
 */

import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { ChevronLeft, CircleCheck, CircleX, Clock3, ListFilter, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { serviceColor } from "@/lib/categoryColors";
import { leadCategory, UNCATEGORIZED, type CategoryRef, type ReasonCodeRef } from "@/lib/reasonCodeCategories";
import styles from "./ui.module.css";

/** `danger` is for the one action that calls something off for good. */
type ButtonVariant = "filled" | "outlined" | "text" | "danger";

export function Button({ variant = "filled", href, onClick, disabled, children, type = "button", title, opens, busy = false }: {
  variant?: ButtonVariant; href?: string; onClick?: () => void; disabled?: boolean; children: ReactNode; type?: "button" | "submit"; title?: string;
  /** The id of a popup this button opens and closes. */
  opens?: string;
  /** What it did last is still on its way: it takes no press, and unlike a disabled button it keeps the keyboard's place. */
  busy?: boolean;
}) {
  const className = `${styles.button} ${styles[variant]}`;
  if (href !== undefined && !disabled) return <Link className={className} href={href} title={title}>{children}</Link>;
  return <button type={type} className={className} onClick={busy ? undefined : onClick} disabled={disabled} aria-disabled={busy || undefined} title={title} popoverTarget={busy ? undefined : opens} aria-haspopup={opens === undefined ? undefined : "dialog"}>{children}</button>;
}

export interface ToggleItem { key: string; label: string; icon: LucideIcon; href: string }

/** The Calendar, Map View and Dual View switch: links, so every view has its own address. */
export function SegmentedToggle({ items, selected, label }: { items: readonly ToggleItem[]; selected: string; label: string }) {
  return (
    <nav className={styles.toggle} aria-label={label}>
      {items.map(({ key, label: text, icon: Icon, href }) => <Link key={key} href={href} className={key === selected ? styles.toggleSelected : undefined}
        aria-current={key === selected ? "page" : undefined}><Icon size={14} aria-hidden />{text}</Link>)}
    </nav>
  );
}

/** A removable chip, as in the "Display Calendar For" picker. */
export function Chip({ children, onRemove, removeLabel }: { children: ReactNode; onRemove?: () => void; removeLabel?: string }) {
  return (
    <span className={styles.chip}>
      {children}
      {onRemove && <button type="button" onClick={onRemove} aria-label={removeLabel}><CircleX size={12} aria-hidden /></button>}
    </span>
  );
}

/** A reason code category as a pill in its color, the one its visits have on the Schedule; gray for codes in none. */
export function CategoryTag({ category }: { category: CategoryRef | null }) {
  const { color, text } = serviceColor(category), name = category?.name ?? UNCATEGORIZED;
  const style: CSSProperties & Record<"--svc", string> = { "--svc": color, color: text };
  return <span className={styles.categoryTag} style={style} title={name} data-category-tag>{name}</span>;
}

/** What kind of work an order is: its first reason code's category, and the work order type beside it. */
export function OrderKind({ codes, type, none }: { codes: readonly ReasonCodeRef[]; type: string | null; none?: string }) {
  return <span className={styles.orderKind}><CategoryTag category={leadCategory(codes)} />{type ?? (none === undefined ? null : <span className={styles.orderKindNone}>{none}</span>)}</span>;
}

/**
 * The work order statuses the portal knows today. The design also has Dispatched and Outstanding; they need data the
 * portal does not keep yet, so they are not drawn.
 */
export type WorkOrderStatus = "SCHEDULED" | "COMPLETED";

export const STATUS_LABEL: Readonly<Record<WorkOrderStatus, string>> = { SCHEDULED: "Scheduled", COMPLETED: "Completed" };

export function StatusIcon({ status, size = 13 }: { status: WorkOrderStatus; size?: number }) {
  const label = STATUS_LABEL[status];
  if (status === "COMPLETED") return <span className={`${styles.status} ${styles.statusCompleted}`} role="img" aria-label={label} title={label}>
    <CircleCheck size={size} aria-hidden />
  </span>;
  return <span className={`${styles.status} ${styles.statusScheduled}`} role="img" aria-label={label} title={label}>
    <Clock3 size={size} aria-hidden />
  </span>;
}

/** Breadcrumb, title, an optional one-line description and actions at the top of every page. `back` is the page this one was opened from. */
export function PageHeader({ crumbs, title, description, actions, className, back }: {
  crumbs: readonly string[]; title: string; description?: ReactNode; back?: string; actions?: ReactNode; className?: string;
}) {
  return (
    <div className={`${styles.pageHeader} ${className ?? ""}`}>
      <div>
        <nav className={styles.crumbs} aria-label="Breadcrumb">
          <ol>{crumbs.map((crumb, index) => <li key={`${index}-${crumb}`} aria-current={index === crumbs.length - 1 ? "page" : undefined}>{crumb}</li>)}</ol>
        </nav>
        {back !== undefined && <Link className={styles.back} href={back}><ChevronLeft size={15} aria-hidden />Back</Link>}
        <h1 className={styles.title}>{title}</h1>
        {description !== undefined && <p className={styles.description}>{description}</p>}
      </div>
      {actions && <div className={styles.headerActions}>{actions}</div>}
    </div>
  );
}

/** The row of filters under the page header, with Clear filters at the end. */
export function FilterBar({ children, onClear, canClear, className }: { children: ReactNode; onClear?: () => void; canClear: boolean; className?: string }) {
  return (
    <div className={`${styles.filterBar} ${className ?? ""}`} role="group" aria-label="Filters">
      <span className={styles.filterLead}><ListFilter size={14} aria-hidden />Filters</span>
      {children}
      <button type="button" className={styles.clearFilters} onClick={onClear} disabled={!canClear}>Clear Filters</button>
    </div>
  );
}

/** A white rounded panel on the canvas. */
export function Panel({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return <section className={`${styles.panel} ${className ?? ""}`} aria-label={label}>{children}</section>;
}

export function EmptyState({ icon: Icon, title, children, actions }: { icon: LucideIcon; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className={styles.empty} role="status">
      <Icon size={26} aria-hidden />
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {actions && <div className={styles.emptyActions}>{actions}</div>}
    </div>
  );
}

/** A small close button for popovers and drawers. */
export function CloseButton({ onClick, label }: { onClick: () => void; label: string }) {
  return <button type="button" className={styles.close} onClick={onClick} aria-label={label}><X size={16} aria-hidden /></button>;
}

/**
 * Says that the values a form was opened with changed elsewhere while the user was editing (owner's rule, 2026-12-21):
 * the draft is kept, and Load Their Changes replaces it with the current values.
 */
export function ChangedElsewhere({ message, onLoad }: { message: string; onLoad: () => void }) {
  return (
    <div className={styles.changedElsewhere} role="status" data-changed-elsewhere>
      <span>{message}</span>
      <Button variant="outlined" onClick={onLoad}>Load Their Changes</Button>
    </div>
  );
}
