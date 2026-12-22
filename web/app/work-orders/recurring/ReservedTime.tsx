"use client";

import { useState } from "react";
import { splitAccountName } from "@/lib/accountName";
import { errorMessage, reservationBooked, reservationReleased } from "@/lib/contracts";
import type { OutreachRow } from "@/lib/outreach";
import { InputField } from "@/app/portal/ui/fields";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { send } from "@/app/customers/browser";
import { Confirm, Modal, ModalForm } from "@/app/customers/Modal";
import { aboutVisit } from "./OutreachWindows";
import styles from "./outreach.module.css";

/** One write to a reservation: whether it is under way, and what went wrong. */
function useReservation(row: OutreachRow, action: "book" | "release", failed: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useLiveHold(busy);
  const { reserved } = row;
  async function run(body: unknown, done: () => void) {
    if (reserved === null) { setError("This time is no longer reserved."); return; }
    setBusy(true); setError(null);
    const url = `/api/recurring/reservations/${encodeURIComponent(reserved.id)}/${action}`;
    try { await (action === "book" ? send(url, "POST", body, reservationBooked) : send(url, "POST", body, reservationReleased)); done(); }
    catch (cause) { setError(errorMessage(cause, failed)); setBusy(false); }
  }
  return { busy, error, run };
}

/** A technician's time that was reserved for a due visit: it can be booked, or given back. */
export function ReservedTime({ row, onBook, onRelease }: { row: OutreachRow; onBook: () => void; onRelease: () => void }) {
  const { reserved, customer } = row;
  if (reserved === null) return null;
  return <div className={styles.reserved}><span>Reserved {reserved.day}</span><small>{reserved.time} with {reserved.technician}</small>
    <span className={styles.links}><button type="button" aria-label={`Book the time reserved for ${customer}`} onClick={onBook}>Book</button><button type="button" aria-label={`Release the time reserved for ${customer}`} onClick={onRelease}>Release</button></span></div>;
}

/** Takes the work order in for a reserved time. It asks who the contact is, as WaterFlex keeps an account's name in one field. */
export function BookReservedWindow({ row, onClose, onDone }: { row: OutreachRow; onClose: () => void; onDone: (message: string) => void }) {
  const [contact, setContact] = useState(() => { const name = splitAccountName(row.accountName); return { firstName: name?.firstName ?? "", lastName: name?.lastName ?? "", email: row.contact.profile.email ?? row.contact.email ?? "", phone: row.contact.profile.phone ?? row.contact.phone ?? "" }; });
  const { busy, error, run } = useReservation(row, "book", "The work order could not be added. Try again."), { reserved } = row;
  const set = (changed: Partial<typeof contact>) => setContact(was => ({ ...was, ...changed })), ready = Object.values(contact).every(value => value.trim() !== "");
  const trimmed = { firstName: contact.firstName.trim(), lastName: contact.lastName.trim(), email: contact.email.trim(), phone: contact.phone.trim() };
  return <Modal title="Book the Reserved Time" note={aboutVisit(row)} onClose={() => { if (!busy) onClose(); }} layout="work" size="small">
    <ModalForm busy={busy} error={error} action="Add Work Order" ready={ready && reserved !== null} onCancel={onClose} onSubmit={() => void run(trimmed, () => onDone("The work order was added. It is under Booked, to place on the Schedule."))}>
      <p className={styles.phone}>{reserved === null ? "This time is no longer reserved." : `${reserved.day}, ${reserved.time} with ${reserved.technician}. The work order is added now, and its link opens the Schedule on that day to place it.`}</p>
      <InputField label="First Name" value={contact.firstName} required autoComplete="off" onChange={firstName => set({ firstName })} />
      <InputField label="Last Name" value={contact.lastName} required autoComplete="off" onChange={lastName => set({ lastName })} />
      <InputField label="Phone" type="tel" value={contact.phone} required autoComplete="off" onChange={phone => set({ phone })} />
      <InputField label="Email" type="email" value={contact.email} required autoComplete="off" onChange={email => set({ email })} />
    </ModalForm>
  </Modal>;
}

/** Asks before a reserved time is given back: the portal no longer reserves times, so it cannot be had again. */
export function ReleaseWindow({ row, onClose, onDone }: { row: OutreachRow; onClose: () => void; onDone: (message: string) => void }) {
  const { busy, error, run } = useReservation(row, "release", "The time could not be released. Try again."), { reserved } = row;
  return <Confirm title="Release the reserved time?" stay="Keep Time" go="Release" busy={busy} error={error} onStay={onClose} onGo={() => void run({}, () => onDone("The reserved time was released."))}
    note={`${reserved === null ? "The time" : `${reserved.day}, ${reserved.time} with ${reserved.technician}`} is given back, and ${row.customer}'s visit still has to be booked. A released time cannot be reserved again.`} />;
}
