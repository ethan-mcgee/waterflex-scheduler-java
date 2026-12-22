"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { errorMessage } from "@/lib/contracts";
import { deliveryAdded, deliveryRemoved } from "@/lib/customerContracts";
import type { DeliveryChoices } from "@/lib/customerDeliveries";
import { shortDate } from "@/lib/customerWorkOrdersCore";
import { itemAmounts, MAX_DELIVERY_MESSAGE, MAX_ITEM_NAME, MAX_ITEMS, parseItemPrice, parseQuantity, ticketTotals } from "@/lib/deliveryCore";
import { money } from "@/lib/moneyCore";
import { sameDraft } from "@/lib/syncedDraftCore";
import { useLiveHold, useLiveRefresh } from "@/app/portal/LiveChanges";
import { Button } from "@/app/portal/ui";
import { customerApi, send } from "./browser";
import { CheckField, ChoiceField, InputField } from "./fields";
import { Confirm, Modal, ModalForm, QuitConfirm } from "./Modal";
import { useNotice } from "./useNotice";
import styles from "./customers.module.css";

interface ItemDraft { key: number; productId: string; description: string; quantity: string; unitPrice: string }
interface Draft { serviceNumber: string; date: string; message: string; truck: string; poNumber: string; skipNext: boolean; items: ItemDraft[] }
const emptyItem = (key: number): ItemDraft => ({ key, productId: "", description: "", quantity: "", unitPrice: "" });
const NEW_DELIVERY: Draft = { serviceNumber: "", date: "", message: "", truck: "", poNumber: "", skipNext: false, items: [emptyItem(0)] };
const untouched = (item: ItemDraft) => sameDraft(item, emptyItem(item.key));

interface DeliveryFor { accountNumber: string; who: string; today: string; choices: DeliveryChoices }

function DeliveryDialog({ accountNumber, who, today, choices, onClose, onAdded }: DeliveryFor & { onClose: () => void; onAdded: (number: string) => void }) {
  const [draft, setDraft] = useState(NEW_DELIVERY);
  // The same request sent again, after an answer that was lost, returns the delivery it made; an edit makes a new one.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<"quit" | { remove: number } | null>(null);
  const refresh = useLiveRefresh();
  useLiveHold(busy);

  const change = (next: Draft) => { setDraft(next); setRequestId(crypto.randomUUID()); setError(null); };
  const set = (changed: Partial<Draft>) => change({ ...draft, ...changed });
  const setItem = (key: number, changed: Partial<ItemDraft>) => set({ items: draft.items.map(item => item.key === key ? { ...item, ...changed } : item) });
  const service = choices.services.find(item => item.number === draft.serviceNumber);
  const nextDate = service?.nextDate ?? null;

  const rows = draft.items.map(item => {
    const product = choices.products.find(entry => entry.id === item.productId);
    const quantity = parseQuantity(item.quantity), unitPrice = parseItemPrice(item.unitPrice);
    return { item, product, amounts: quantity === null || unitPrice === null ? null : itemAmounts(quantity, unitPrice, product?.taxFree ?? choices.taxExempt) };
  });
  const filled = rows.filter(row => !untouched(row.item));
  const totals = ticketTotals(filled.flatMap(row => row.amounts === null ? [] : [row.amounts]));
  // A sum is shown once every item has its amount; before that it would be short, or $0.00 for nothing.
  const priced = filled.length > 0 && filled.every(row => row.amounts !== null);
  const problem = draft.date === "" ? "Choose the delivery date." : draft.date < today ? "Choose today or a later day." : filled.length === 0 ? "Add at least one product."
    : filled.some(row => row.item.description.trim() === "") ? "Choose a product for each item." : filled.some(row => parseQuantity(row.item.quantity) === null) ? "Enter a quantity above zero for each item."
      : filled.some(row => row.amounts === null) ? "Enter a unit price for each item, such as 6.97." : null;

  // Save waits for what every delivery needs; a value that is wrong is said when it is pressed.
  const ready = draft.date !== "" && filled.length > 0 && filled.every(({ item }) => item.description.trim() !== "" && item.quantity.trim() !== "" && item.unitPrice.trim() !== "");
  const empty = sameDraft({ ...draft, items: [] }, { ...NEW_DELIVERY, items: [] }) && filled.length === 0;
  const leave = () => { if (busy) return; if (empty) onClose(); else setAsking("quit"); };
  const remove = (key: number) => { const items = draft.items.filter(item => item.key !== key); set({ items: items.length === 0 ? [emptyItem(key + 1)] : items }); setAsking(null); };
  async function save() {
    if (problem !== null) { setError(problem); return; }
    setBusy(true); setError(null);
    try {
      const { number } = await send(customerApi(accountNumber, "deliveries"), "POST", { requestId, date: draft.date, serviceNumber: draft.serviceNumber === "" ? null : draft.serviceNumber, skipNext: draft.skipNext && nextDate !== null,
        message: draft.message, truck: draft.truck, poNumber: draft.poNumber,
        items: filled.map(({ item }) => ({ productId: item.productId === "" ? null : item.productId, description: item.description, quantity: item.quantity, unitPrice: item.unitPrice })) }, deliveryAdded);
      refresh();
      onAdded(number);
    } catch (cause) { setError(errorMessage(cause, "The delivery could not be saved. Try again.")); setBusy(false); }
  }

  return <Modal title="Add Delivery" note={who} onClose={leave} size="wide">
    <ModalForm action="Save" ready={ready} busy={busy} error={error} onCancel={leave} onSubmit={() => void save()}>
      <div className={styles.fieldTrio}>
        <ChoiceField label="Service" value={draft.serviceNumber} onChange={serviceNumber => set({ serviceNumber, skipNext: false })}
          options={[{ value: "", label: "Not for a service" }, ...choices.services.map(item => ({ value: item.number, label: item.description === null ? item.number : `${item.number} ${item.description}` }))]} />
        <InputField label="Date" type="date" value={draft.date} min={today} required hint="Required" onChange={date => set({ date })} />
        <InputField label="Message (Optional)" value={draft.message} maxLength={MAX_DELIVERY_MESSAGE} onChange={message => set({ message })} />
        <InputField label="Truck (Optional)" value={draft.truck} maxLength={20} onChange={truck => set({ truck })} />
        {nextDate === null ? <p className={styles.hint}>{choices.services.length === 0 ? "No delivery service is on file, so there is no regular date to skip." : service === undefined ? "Choose a service to skip its next regular delivery." : "This service has no next regular delivery."}</p>
          : <CheckField label={`Skip Next Regular Delivery Date, ${shortDate(nextDate)}`} checked={draft.skipNext} onChange={skipNext => set({ skipNext })} />}
        <InputField label="Purchase Order (Optional)" value={draft.poNumber} maxLength={80} onChange={poNumber => set({ poNumber })} />
      </div>
      <section className={styles.items} aria-labelledby="delivery-items"><h3 id="delivery-items">Items</h3>
        <table className={styles.table}>
          <thead><tr><th>Quantity</th><th>Product</th><th>Unit Price</th><th className={styles.number}>Extended Total</th><th className={styles.number}>Line Tax</th><th><span className="sr-only">Remove</span></th></tr></thead>
          <tbody>{rows.map(({ item, product, amounts }, index) => <tr key={item.key} data-item={index + 1}>
            <td><input aria-label={`Quantity of item ${index + 1}`} inputMode="decimal" maxLength={8} value={item.quantity} onChange={event => setItem(item.key, { quantity: event.target.value })} /></td>
            <td>{choices.products.length === 0
              ? <input aria-label={`Product of item ${index + 1}`} maxLength={MAX_ITEM_NAME} value={item.description} onChange={event => setItem(item.key, { description: event.target.value })} />
              : <select aria-label={`Product of item ${index + 1}`} value={item.productId} onChange={event => { const chosen = choices.products.find(entry => entry.id === event.target.value);
                setItem(item.key, { productId: chosen?.id ?? "", description: chosen?.name ?? "", unitPrice: chosen?.unitPrice ?? "" }); }}>
                <option value="">Select a product</option>{choices.products.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>}
              {product?.byQuantity === true && <p className={styles.hint}>This customer&apos;s price depends on the quantity. See Price Overrides in Customer Details.</p>}</td>
            <td><input aria-label={`Unit price of item ${index + 1}`} inputMode="decimal" maxLength={12} value={item.unitPrice} onChange={event => setItem(item.key, { unitPrice: event.target.value })} /></td>
            <td className={styles.number}>{amounts !== null && money(amounts.extended)}</td>
            <td className={styles.number}>{amounts !== null && (amounts.tax === null ? <span className={styles.quiet}>Not Known</span> : money(amounts.tax))}</td>
            <td><button type="button" className={styles.iconButton} aria-label={`Remove item ${index + 1}`} disabled={rows.length === 1 && untouched(item)} onClick={() => { if (untouched(item)) remove(item.key); else setAsking({ remove: item.key }); }}><Trash2 size={15} aria-hidden /></button></td>
          </tr>)}</tbody>
        </table>
        {draft.items.length < MAX_ITEMS && <div className={styles.addRow}><button type="button" className={styles.addLine} onClick={() => setDraft({ ...draft, items: [...draft.items, emptyItem(Math.max(...draft.items.map(item => item.key)) + 1)] })}>Add Another Product</button></div>}
        {priced && <p className={`${styles.sum} ${styles.grandSum}`}>{totals.total === null ? "Total Before Tax" : "Ticket Total"} <strong data-ticket-total>{money(totals.beforeTax)}</strong></p>}
        {priced && totals.total === null && <p className={styles.hint}>The portal has no tax rates, so the tax on taxed products is not known here.</p>}
      </section>
      <p className={styles.hint}>This delivery is kept in the portal only. WaterFlex is not told about it, or about a skipped date.</p>
    </ModalForm>
    {asking === "quit" && <QuitConfirm what="adding this delivery" stay="Continue Adding Delivery" onStay={() => setAsking(null)} onQuit={onClose} />}
    {asking !== null && asking !== "quit" && <Confirm title="Are you sure you want to delete this item from the list?" note="It will disappear from the list with all its details." stay="Cancel" go="Delete" onStay={() => setAsking(null)} onGo={() => remove(asking.remove)} />}
  </Modal>;
}

/** Opens the Add Delivery window: "Add New" on the board, or the page's button. */
export function AddDeliveryButton({ compact = false, ...delivery }: DeliveryFor & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const { tell, note } = useNotice();
  return <>
    <Button variant="text" onClick={() => setOpen(true)}>{compact ? <>Add New<span className="sr-only"> Delivery</span></> : "Add Delivery"}</Button>
    {open && <DeliveryDialog {...delivery} onClose={() => setOpen(false)} onAdded={number => { setOpen(false); tell(`Delivery ${number} was added.`); }} />}
    {note}
  </>;
}

/** Takes back a delivery that was added in the portal, once asked. */
export function RemoveDeliveryButton({ accountNumber, number }: { accountNumber: string; number: string }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useLiveRefresh();
  async function remove() {
    setBusy(true); setError(null);
    try { await send(customerApi(accountNumber, `deliveries/${encodeURIComponent(number)}`), "DELETE", undefined, deliveryRemoved); refresh(); }
    catch (cause) { setError(errorMessage(cause, "The delivery could not be removed. Try again.")); setBusy(false); }
  }
  return <>
    <Button variant="text" onClick={() => { setError(null); setAsking(true); }}>Remove<span className="sr-only"> delivery {number}</span></Button>
    {asking && <Confirm title={`Remove delivery ${number}?`} note="It was added in the portal, and it will be gone from here for good." stay="Keep Delivery" go={busy ? "Removing..." : "Remove"} busy={busy} error={error} onStay={() => { if (!busy) setAsking(false); }} onGo={() => void remove()} />}
  </>;
}
