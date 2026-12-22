import type { ReactNode } from "react";
import { Check, FileClock, FileX2 } from "lucide-react";
import { dayOf, nothingToShow } from "@/lib/customerDataCore";
import type { CustomerKind } from "@/lib/customerImportCore";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { money, plainDecimal, storedCents, unitPrice, type StoredDecimal } from "@/lib/moneyCore";
import { Button, EmptyState } from "@/app/portal/ui";
import styles from "./customers.module.css";

/* How the customer pages write imported values. A value WaterFlex did not give reads "Not given", never $0.00 or No. */

const Missing = () => <span className={styles.quiet}>Not given</span>;

export function Cash({ value }: { value: StoredDecimal | null }) {
  const cents = storedCents(value);
  return cents === null ? <Missing /> : cents < 0 ? <span className={styles.credit}>{money(cents)}</span> : <>{money(cents)}</>;
}
/** A dash, read aloud as what it stands for. */
export const Dash = ({ means }: { means: string }) => <><span aria-hidden>-</span><span className="sr-only">{means}</span></>;
/** What is still owed on an invoice: a dash once nothing is. */
export function OpenCash({ value }: { value: StoredDecimal | null }) {
  return storedCents(value) === 0 ? <Dash means="$0.00" /> : <Cash value={value} />;
}
export const UnitPrice = ({ value }: { value: StoredDecimal | null }) => value === null ? <Missing /> : <>{unitPrice(value)}</>;
export const Quantity = ({ value }: { value: StoredDecimal | null }) => value === null ? <Missing /> : <>{plainDecimal(value)}</>;
export const Percent = ({ value }: { value: StoredDecimal | null }) => value === null ? <Missing /> : <>{plainDecimal(value, 3)}%</>;
export const Day = ({ value }: { value: Date | null }) => value === null ? <Missing /> : <>{shortDate(dayOf(value))}</>;
export const YesNo = ({ value }: { value: boolean | null }) => value === null ? <Missing /> : <>{value ? "Yes" : "No"}</>;
/** Whether a transaction is on a statement: a check mark, or a dash when it is not. */
export const Billed = ({ value }: { value: boolean | null }) => value === null ? <Missing /> : value ? <Check size={14} aria-label="Billed" /> : <Dash means="Not billed" />;
export const Words = ({ value }: { value: string | number | null }) => value === null ? <Missing /> : <>{value}</>;

/** What a delivery comes to: its total, or, while its tax is not known, what its items come to before tax. `bare` leaves out the word Total. */
export function DeliveryTotal({ delivery, bare = false }: { delivery: { total: StoredDecimal | null; lines: readonly { extendedPrice: StoredDecimal | null }[] }; bare?: boolean }) {
  const extended = delivery.lines.map(line => storedCents(line.extendedPrice));
  const beforeTax = delivery.total !== null || extended.length === 0 ? null : extended.reduce<number | null>((sum, cents) => sum === null || cents === null ? null : sum + cents, 0);
  if (beforeTax === null) return <>{!bare && "Total "}<strong><Cash value={delivery.total} /></strong></>;
  return bare ? <><strong>{money(beforeTax)}</strong> before tax</> : <>Total Before Tax <strong>{money(beforeTax)}</strong></>;
}

/** Labeled values in columns. */
export function Facts({ children }: { children: ReactNode }) { return <dl className={styles.facts}>{children}</dl>; }
export function Fact({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <div className={wide === true ? styles.valueWide : undefined}><dt>{label}</dt><dd>{children}</dd></div>;
}

/** A card or section with nothing in it: never imported, or this customer has none. */
export function Nothing({ kind, imported }: { kind: CustomerKind; imported: ReadonlySet<CustomerKind> }) {
  return <p className={styles.nothing}>{nothingToShow(kind, imported.has(kind))}</p>;
}
/** The same for a whole page. */
export function NothingPage({ kind, imported, none }: { kind: CustomerKind; imported: ReadonlySet<CustomerKind>; none: string }) {
  return imported.has(kind) ? <EmptyState icon={FileX2} title={none}>{nothingToShow(kind, true)}</EmptyState>
    : <EmptyState icon={FileClock} title="Not Imported Yet">{nothingToShow(kind, false)}</EmptyState>;
}

/** Drawn as designed, and off: the portal has no email provider. */
export function EmailButton({ children }: { children: ReactNode }) {
  return <Button variant="text" disabled title="Email is not set up yet.">{children}</Button>;
}
