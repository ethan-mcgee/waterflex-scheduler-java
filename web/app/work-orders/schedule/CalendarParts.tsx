import type { ReactNode } from "react";
import { MapPin } from "lucide-react";
import AvatarPhoto from "@/app/components/AvatarPhoto";
import type { CardLayout } from "@/lib/calendarFitCore";
import { cardAccountLine, initials } from "@/lib/workOrdersDayCore";
import styles from "./calendar.module.css";

// What the Schedule and the small calendar on a customer's page draw alike: a visit's lines and a technician's head.

/** What a visit's card says. `label` is its reason codes and `request` what the customer asked for. */
export interface VisitText { time: string; customerName: string; accountNumber: string | null; label: string; postalCode: string; request: string | null }

/** The lines a visit's card has room for. A `note` stands in place of its third line. */
export function VisitLines({ visit, layout, note = null }: { visit: VisitText; layout: CardLayout; note?: ReactNode }) {
  const { time, customerName, accountNumber, label, postalCode, request } = visit;
  // The customer request is the card's description; a work order without one draws no description line.
  const description = layout.kind === "stacked" && layout.descriptionLines > 0 && request !== null && request.trim() !== "" ? { text: request, lines: layout.descriptionLines } : null;
  return <span className={styles.cardBody}>
    <span className={styles.visitLine}>
      <span className={styles.visitTime}>{time}</span>
      {layout.kind === "single" ? <span className={styles.visitInlineCustomer}>{customerName}</span>
        : layout.place && <span className={styles.visitPlace} data-card-place><MapPin size={10} aria-hidden /><span className={styles.visitZip}>{postalCode}</span></span>}
    </span>
    {layout.kind === "stacked" && <span className={styles.visitCustomer}>{customerName}</span>}
    {note ?? (layout.kind === "stacked" && layout.thirdLine !== null && <span className={styles.visitMeta} data-card-meta>{layout.thirdLine === "account" ? cardAccountLine(accountNumber, label) : label}</span>)}
    {description !== null && <span className={styles.visitDescription} style={{ WebkitLineClamp: description.lines }} data-card-description>{description.text}</span>}
  </span>;
}

export interface TechnicianLook { name: string; color: string; /** Null when the technician has no photo, and their initials show. */ photoUrl: string | null }

/** In the technician's color, as on the map, so a column and a route read as the same person; a photo is ringed in it. */
export function TechnicianAvatar({ technician: { name, color, photoUrl } }: { technician: TechnicianLook }) {
  return <span className={styles.techAvatar} aria-hidden="true" data-technician-avatar style={{ background: color, ...(photoUrl === null ? {} : { boxShadow: `0 0 0 1.5px ${color}` }) }}>
    <AvatarPhoto src={photoUrl} fallback={initials(name)} /></span>;
}

/** The head of a technician's column. `children` stand beside the name, which keeps every head the same height. */
export function TechnicianHead({ id, technician, closed, last, children }: { id: string; technician: TechnicianLook; closed: boolean; /** Whether it is the right-most column. */ last: boolean; children?: ReactNode }) {
  return <div className={`${styles.dayColumnHeader} ${last ? styles.lastColumn : ""} ${closed ? styles.closedDayHeader : ""}`} style={{ borderTopColor: technician.color }} data-technician-column={id}>
    <span className={styles.techWho}>
      <TechnicianAvatar technician={technician} />
      {/* Cut short in a narrow column, so the whole name shows on hover. */}
      <span className={styles.techName} title={technician.name}>{technician.name}</span>
      {children}
    </span>
  </div>;
}
