import { calendarDateInTz, formatTimeRange } from "@/lib/date";
import { dayOf } from "@/lib/customerDataCore";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { money, storedCents } from "@/lib/moneyCore";
import type { FinishedReview } from "@/lib/workOrderReviews";
import { CodeLines } from "@/app/work-orders/WorkOrderList";
import { Cash, Quantity, UnitPrice } from "./values";
import styles from "./customers.module.css";

/** A minute of the visit's day as an instant whose UTC time reads the same. */
const clock = (minute: number) => new Date(minute * 60_000).toISOString();

/** What was done on a finalized visit, on its work order's page and printed ticket. */
export default function VisitReview({ review, zone }: { review: FinishedReview; zone: string }) {
  const blank = <span className={styles.quiet}>Not given</span>;
  const extended = review.charges.map(row => storedCents(row.extendedPrice)), sum = extended.every(cents => cents !== null) ? extended.reduce((total, cents) => total + cents, 0) : null;
  return <section aria-labelledby="visit-review">
    <h2 id="visit-review" className={styles.sheetHeading}>What Was Done</h2>
    <dl className={styles.sheetFacts}>
      <div><dt>Actual Time</dt><dd>{review.start === null || review.end === null ? blank : formatTimeRange(clock(review.start), clock(review.end), "UTC", "en-US")}</dd></div>
      <div><dt>Finalized</dt><dd>{review.finalizedAt === null ? blank : `${shortDate(calendarDateInTz(review.finalizedAt, zone))}${review.finalizedBy === null ? "" : ` by ${review.finalizedBy}`}`}</dd></div>
    </dl>
    <dl className={`${styles.sheetText} ${styles.sheetPair}`}><div><dt>Result Codes</dt><dd><CodeLines codes={review.results} none="Not given" /></dd></div><div><dt>Technician Notes</dt><dd>{review.notes ?? blank}</dd></div></dl>
    {review.equipment.length > 0 && <><h3 className={styles.sheetHeading}>Equipment Serviced</h3><table className={`${styles.table} ${styles.bordered}`}>
      <thead><tr><th>Equipment</th><th>Condition</th><th>Purchase Date</th><th className={styles.number}>Price</th><th>Warranty Period</th><th>Vendor Invoice</th></tr></thead>
      <tbody>{review.equipment.map(row => <tr key={row.position}><td>{row.description}</td><td>{row.condition ?? blank}</td><td>{row.purchaseDate === null ? blank : shortDate(dayOf(row.purchaseDate))}</td>
        <td className={styles.number}>{row.price === null ? blank : <Cash value={row.price} />}</td><td>{row.warranty ?? blank}</td><td>{row.vendorInvoiceNumber ?? blank}</td></tr>)}</tbody></table></>}
    {review.charges.length > 0 && <><h3 className={styles.sheetHeading}>Parts and Charges</h3><table className={`${styles.table} ${styles.bordered}`}>
      <thead><tr><th>Product</th><th className={styles.number}>Quantity</th><th className={styles.number}>Unit Price</th><th className={styles.number}>Extended Total</th><th className={styles.number}>Tax</th></tr></thead>
      <tbody>{review.charges.map(row => <tr key={row.position}><td>{row.description}</td><td className={styles.number}><Quantity value={row.quantity} /></td><td className={styles.number}><UnitPrice value={row.unitPrice} /></td>
        <td className={styles.number}><Cash value={row.extendedPrice} /></td><td className={styles.number}>{row.tax === null ? <span className={styles.quiet}>Not Known</span> : <Cash value={row.tax} />}</td></tr>)}</tbody></table>
      {sum !== null && <p className={styles.sum}>Total Before Tax <strong>{money(sum)}</strong></p>}</>}
  </section>;
}
