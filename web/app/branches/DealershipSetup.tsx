"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { errorMessage, readResponse } from "@/lib/contracts";
import Avatar from "@/app/components/Avatar";
import ui from "@/app/components/ui.module.css";
import { ChangedElsewhere, PageHeader } from "@/app/portal/ui";
import { useLiveHold } from "@/app/portal/LiveChanges";
import { useSyncedDraft } from "@/app/portal/useSyncedDraft";
import DepotPinMap from "./DepotPinMap";
import styles from "./dealerships.module.css";

type Anchor = "HOME" | "DEPOT";
type Depot = {
  id: string; dealershipId: string; metroId: string; name: string; lat: number; lng: number;
  address: Address; hasSavedAddress: boolean;
  departure: Anchor; returnTo: Anchor; policyEffectiveDate: string; technicianCount: number;
  upcomingPolicy: { departure: Anchor; returnTo: Anchor; effectiveDate: string } | null;
};
type Dealership = { id: string; name: string };
type Address = { line1: string; city: string; state: string; postalCode: string };
type Pin = { lat: number; lng: number };

const created = z.object({ success: z.literal(true), id: z.string() });
const saved = z.object({ success: z.literal(true), effectiveDate: z.iso.date() });
const pinsResponse = z.object({ candidates: z.array(z.object({
  lat: z.number().finite().min(-90).max(90), lng: z.number().finite().min(-180).max(180),
  precision: z.enum(["ROOFTOP", "APPROXIMATE"]),
})) });

const EMPTY_ADDRESS: Address = { line1: "", city: "", state: "", postalCode: "" };
const LOOKUP_DEBOUNCE_MS = 700;

export default function DealershipSetup({ metros, depots, dealerships }: {
  metros: Array<{ id: string; name: string }>; depots: Depot[]; dealerships: Dealership[];
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [dealershipId, setDealershipId] = useState(dealerships[0]?.id ?? "");
  const [metroId, setMetroId] = useState(metros[0]?.id ?? "");
  const [depotName, setDepotName] = useState("");
  const [address, setAddress] = useState<Address>(EMPTY_ADDRESS);
  const [pin, setPin] = useState<Pin | null>(null);
  const [lookup, setLookup] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [lookupError, setLookupError] = useState("");
  const lookupVersion = useRef(0);
  const [departure, setDeparture] = useState<Anchor>("HOME");
  const [returnTo, setReturnTo] = useState<Anchor>("HOME");
  const [editingDepotId, setEditingDepotId] = useState<string | null>(null);
  const [editingDetailsId, setEditingDetailsId] = useState<string | null>(null);
  const [editingDealershipId, setEditingDealershipId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<{ area: "dealership" | "depot" | "policy" | "dealershipEdit" | "depotEdit"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useLiveHold(busy);
  // An editor whose dealership or depot was removed elsewhere closes and says so.
  const removedElsewhere = (editingDealershipId !== null && !dealerships.some(item => item.id === editingDealershipId))
    || [editingDepotId, editingDetailsId].some(id => id !== null && !depots.some(item => item.id === id));

  const addressComplete = Object.values(address).every(value => value.trim());
  const depotFieldsReady = Boolean(dealershipId) && Boolean(metroId) && depotName.trim().length > 0 && addressComplete;
  // A located pin belongs to complete depot fields: when readiness changes, the lookup starts over. Address edits reset
  // it in updateAddress. Adjusting state during render (not in an effect) keeps the stale pin from ever painting.
  const [lookupReady, setLookupReady] = useState(depotFieldsReady);
  if (lookupReady !== depotFieldsReady) { setLookupReady(depotFieldsReady); setPin(null); setLookup("idle"); setLookupError(""); }

  useEffect(() => {
    const version = ++lookupVersion.current;
    if (!depotFieldsReady) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLookup("loading");
      fetch("/api/technicians/geocode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...address, metroId }), signal: controller.signal })
        .then(response => readResponse(response, pinsResponse))
        .then(result => {
          if (controller.signal.aborted || version !== lookupVersion.current) return;
          const best = result.candidates.find(candidate => candidate.precision === "ROOFTOP") ?? result.candidates[0];
          if (best) { setPin({ lat: best.lat, lng: best.lng }); setLookup("done"); }
          else { setPin(null); setLookup("error"); }
        })
        .catch(failure => { if (!controller.signal.aborted && version === lookupVersion.current) { setPin(null); setLookup("error"); setLookupError(errorMessage(failure)); } });
    }, LOOKUP_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [depotFieldsReady, address, metroId]);

  function updateAddress(field: keyof Address, value: string) {
    ++lookupVersion.current; setLookupError(""); setError(null);
    setAddress(current => ({ ...current, [field]: value }));
    setPin(null);
    setLookup("idle");
  }

  async function run(area: "dealership" | "depot" | "policy" | "dealershipEdit" | "depotEdit", action: () => Promise<void>) {
    setBusy(true); setMessage(""); setError(null);
    try { await action(); router.refresh(); }
    catch (failure) { setError({ area, text: errorMessage(failure) }); }
    finally { setBusy(false); }
  }
  async function createDealership() {
    await run("dealership", async () => {
      const response = await fetch("/api/dealerships", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const result = await readResponse(response, created);
      setDealershipId(result.id); setName(""); setMessage("Dealership created. Add its depots below.");
    });
  }
  async function createDepot() {
    if (!pin) return;
    await run("depot", async () => {
      const response = await fetch("/api/depots", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealershipId, metroId, name: depotName, address, confirmedPin: pin, departure, returnTo }) });
      await readResponse(response, created);
      setDepotName(""); setAddress(EMPTY_ADDRESS); setPin(null);
      setMessage("Depot created.");
    });
  }
  async function savePolicy(item: Depot, nextDeparture: Anchor, nextReturn: Anchor) {
    await run("policy", async () => {
      const response = await fetch(`/api/depots/${item.id}/policy`, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ departure: nextDeparture, returnTo: nextReturn }) });
      const result = await readResponse(response, saved);
      setEditingDepotId(null);
      setMessage(`Saved ${item.name} policy for ${result.effectiveDate}. Booked routes were checked.`);
    });
  }
  async function saveDealership(item: Dealership, draftName: string) {
    await run("dealershipEdit", async () => {
      await readResponse(await fetch(`/api/dealerships/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: draftName }) }), z.object({ success: z.literal(true) }));
      setEditingDealershipId(null); setMessage("Dealership name saved.");
    });
  }
  async function saveDepot(item: Depot, details: { name: string; address?: Address; confirmedPin?: Pin }) {
    await run("depotEdit", async () => {
      await readResponse(await fetch(`/api/depots/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(details) }), z.object({ success: z.literal(true) }));
      setEditingDetailsId(null); setMessage("Depot details saved. Booked routes were checked.");
    });
  }

  const filteredDealerships = dealerships.filter(item => item.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className={styles.main}>
      <PageHeader crumbs={["Branches", "Dealerships and Depots"]} title="Dealerships and Depots"
        description="Create a dealership, then add one or more depots under it and set each depot's own departure and return policy." />

      {/* step 1: add dealership */}
      <div className={`${ui.card} ${styles.card}`}>
        <div className={styles.dealershipRow}>
          <div className={styles.stepHead}>
            <span className={styles.stepBadge}>1</span>
            <h2 className={styles.stepTitle}>Add Dealership</h2>
          </div>
          <input
            className={`${styles.textInput} ${styles.nameInput}`}
            placeholder="Foothills Nissan"
            value={name}
            onChange={event => setName(event.target.value)}
          />
          <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={busy || !name.trim()} onClick={createDealership}>
            Create Dealership
          </button>
        </div>
        {error?.area === "dealership" && <p role="alert" className={styles.errorMessage}>{error.text}</p>}
      </div>

      {/* step 2: add depot */}
      <div className={`${ui.card} ${styles.card} ${styles.depotCard}`}>
        <div className={styles.depotCardHead}>
          <span className={styles.stepBadge}>2</span>
          <h2 className={styles.stepTitle}>Add Depot</h2>
        </div>

        <div className={styles.fieldGrid3}>
          <div className={styles.field}>
            <label htmlFor="depot-dealership">Dealership</label>
            <select id="depot-dealership" className={styles.textInput} value={dealershipId} onChange={event => setDealershipId(event.target.value)}>
              <option value="">Choose a Dealership</option>
              {dealerships.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="depot-metro">Metro</label>
            <select id="depot-metro" className={styles.textInput} value={metroId} onChange={event => setMetroId(event.target.value)}>
              {metros.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="depot-name">Depot Name</label>
            <input id="depot-name" className={styles.textInput} value={depotName} onChange={event => setDepotName(event.target.value)} />
          </div>
        </div>

        <div className={styles.fieldGrid4}>
          <div className={styles.field}>
            <label htmlFor="depot-line1">Street Address</label>
            <input id="depot-line1" className={styles.textInput} value={address.line1} onChange={event => updateAddress("line1", event.target.value)} />
          </div>
          <div className={styles.field}>
            <label htmlFor="depot-city">City</label>
            <input id="depot-city" className={styles.textInput} value={address.city} onChange={event => updateAddress("city", event.target.value)} />
          </div>
          <div className={styles.field}>
            <label htmlFor="depot-state">State</label>
            <input id="depot-state" className={styles.textInput} value={address.state} onChange={event => updateAddress("state", event.target.value)} />
          </div>
          <div className={styles.field}>
            <label htmlFor="depot-postal">Postal Code</label>
            <input id="depot-postal" className={styles.textInput} value={address.postalCode} onChange={event => updateAddress("postalCode", event.target.value)} />
          </div>
        </div>

        <div className={styles.mapSection}>
          <div className={styles.mapSectionHead}>
            <p className={ui.sectionLabel} style={{ margin: 0 }}>Confirm Depot Pin</p>
            {lookup === "loading" && <span className={styles.mapStatus}>Locating address&hellip;</span>}
            {lookup === "done" && (
              <span className={styles.mapStatus}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7" /></svg>
                Located automatically from the address above
              </span>
            )}
            {lookup === "error" && <span className={`${styles.mapStatus} ${styles.mapStatusError}`}>{lookupError || "No verified pin found for this address."}</span>}
          </div>
          <div className={styles.mapBoxWrap}>
            {pin ? (
              <>
                <DepotPinMap lat={pin.lat} lng={pin.lng} metroId={metroId} onDrag={(lat, lng) => setPin({ lat, lng })} />
                <span className={styles.mapHint}>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 9l-4 4 4 4M16 9l4 4-4 4M14 4l-4 16" /></svg>
                  Drag pin to adjust
                </span>
              </>
            ) : (
              <div className={styles.mapPlaceholder}>
                {depotFieldsReady ? (lookup === "error" ? "Check the address and try again." : "Locating this address on the map…") : "Fill in the dealership, metro, depot name, and address to locate the pin."}
              </div>
            )}
          </div>
        </div>

        <div className={styles.policyRow}>
          <div className={styles.anchorGroup}>
            <AnchorToggle label="Departure" value={departure} onChange={setDeparture} />
            <AnchorToggle label="Return" value={returnTo} onChange={setReturnTo} />
          </div>
          <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={busy || !pin} onClick={createDepot}>
            Create Depot
          </button>
        </div>
        {error?.area === "depot" && <p role="alert" className={styles.errorMessage}>{error.text}</p>}
        <p className={styles.nextSteps}>Next onboarding steps: add each technician with a verified home address, assign them to a depot, and choose qualifications on the Technicians page.</p>
      </div>

      {/* existing dealerships & depots */}
      <div className={`${ui.card} ${styles.listCard}`}>
        <div className={styles.listHead}>
          <h2 className={styles.listTitle}>Existing Dealerships &amp; Depots</h2>
          <label className={styles.search}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#8c9892" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="10.5" cy="10.5" r="6" /><path d="M20 20l-4.8-4.8" /></svg>
            <input placeholder="Search dealerships" value={search} onChange={event => setSearch(event.target.value)} />
          </label>
        </div>

        <div className={styles.columnHeader}>
          <span className={`${styles.colLabel} ${styles.colName}`}>Dealership / Depot</span>
          <span className={`${styles.colLabel} ${styles.colMetro}`}>Metro</span>
          <span className={`${styles.colLabel} ${styles.colTech}`}>Technicians</span>
          <span className={`${styles.colLabel} ${styles.colDeparture}`}>Today Departure</span>
          <span className={`${styles.colLabel} ${styles.colReturn}`}>Today Return</span>
          <span className={styles.colActions} />
        </div>

        {filteredDealerships.length === 0 && <p className={styles.empty}>No dealerships found.</p>}
        {filteredDealerships.map(item => (
          <div key={item.id}>
            <div className={styles.dealershipGroup}>
              <Avatar name={item.name} size={24} />
              <span className={styles.dealershipGroupName}>{item.name}</span>
              <button type="button" className={styles.editButton} onClick={() => { setEditingDealershipId(item.id); setError(null); }}>Edit Dealership</button>
            </div>
            {editingDealershipId === item.id && <DealershipEditor key={item.id} dealership={item} busy={busy}
              error={error?.area === "dealershipEdit" ? error.text : null} onCancel={() => setEditingDealershipId(null)} onSave={draftName => saveDealership(item, draftName)} />}
            {depots.filter(depot => depot.dealershipId === item.id).map(depot => (
              <div key={depot.id}><DepotRow
                depot={depot}
                metroName={metros.find(metro => metro.id === depot.metroId)?.name ?? depot.metroId}
                editing={editingDepotId === depot.id}
                busy={busy}
                error={error?.area === "policy" && editingDepotId === depot.id ? error.text : null}
                onToggleEdit={() => { setError(null); setEditingDepotId(current => (current === depot.id ? null : depot.id)); }}
                onSave={savePolicy}
                onEditDetails={() => { setEditingDetailsId(current => current === depot.id ? null : depot.id); setError(null); }}
              />
              {editingDetailsId === depot.id && <DepotDetailsEditor onAddressChange={() => setError(null)} key={depot.id} depot={depot} busy={busy}
                error={error?.area === "depotEdit" ? error.text : null} onCancel={() => setEditingDetailsId(null)} onSave={details => saveDepot(depot, details)} />}
              </div>
            ))}
            {!depots.some(depot => depot.dealershipId === item.id) && <p className={styles.empty}>No depots configured.</p>}
          </div>
        ))}
      </div>

      {removedElsewhere && <p role="status" className={styles.savedMessage}>
        What you were editing was removed elsewhere.{" "}
        <button type="button" className={ui.button} onClick={() => { setEditingDealershipId(null); setEditingDepotId(null); setEditingDetailsId(null); }}>Close</button>
      </p>}
      {message && <p role="status" className={styles.savedMessage}>{message}</p>}
    </div>
  );
}

/**
 * A dealership's name open for editing. The draft follows the name as it changes elsewhere: untouched, it takes the new
 * name; edited, it keeps what was typed, says the name changed, and saving waits until the user loads the change.
 */
function DealershipEditor({ dealership, busy, error, onCancel, onSave }: {
  dealership: Dealership; busy: boolean; error: string | null; onCancel: () => void; onSave: (name: string) => Promise<void>;
}) {
  const { draft, setDraft, changedElsewhere, loadLatest } = useSyncedDraft({ name: dealership.name }, { name: dealership.name });
  return <div className={styles.policyPanel}>
    {changedElsewhere && <ChangedElsewhere message="This dealership was renamed elsewhere." onLoad={loadLatest} />}
    <label htmlFor={`dealership-edit-${dealership.id}`}>Dealership Name</label>
    <input id={`dealership-edit-${dealership.id}`} className={styles.textInput} value={draft.name}
      onChange={event => { const name = event.target.value; setDraft(() => ({ name })); }} />
    <button type="button" className={ui.button} onClick={onCancel}>Cancel</button>
    <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={busy || changedElsewhere || !draft.name.trim()}
      onClick={() => void onSave(draft.name)}>Save Dealership</button>
    {error && <p role="alert" className={styles.errorMessage}>{error}</p>}
  </div>;
}

function AnchorToggle({ label, value, onChange }: { label: string; value: Anchor; onChange: (value: Anchor) => void }) {
  return (
    <div>
      <p className={styles.toggleLabel}>{label}</p>
      <div className={styles.toggleGroup} role="group" aria-label={label}>
        <button type="button" aria-pressed={value === "HOME"} className={`${styles.toggleBtn} ${value === "HOME" ? styles.toggleBtnOn : ""}`} onClick={() => onChange("HOME")}>Home</button>
        <button type="button" aria-pressed={value === "DEPOT"} className={`${styles.toggleBtn} ${value === "DEPOT" ? styles.toggleBtnOn : ""}`} onClick={() => onChange("DEPOT")}>Depot</button>
      </div>
    </div>
  );
}

function DepotDetailsEditor({ depot, busy, error, onCancel, onSave, onAddressChange }: {
  depot: Depot; busy: boolean; error: string | null; onCancel: () => void; onAddressChange: () => void;
  onSave: (details: { name: string; address?: Address; confirmedPin?: Pin }) => Promise<void>;
}) {
  // The name and address follow the depot as it changes elsewhere: untouched, they take the new values; edited, they stay
  // and the editor says the depot changed.
  const saved = { name: depot.name, address: depot.address };
  const { draft, setDraft, changedElsewhere, loadLatest } = useSyncedDraft(saved, saved);
  const { name, address } = draft;
  const setName = (value: string) => setDraft(current => ({ ...current, name: value }));
  const [pin, setPin] = useState<Pin | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [lookup, setLookup] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [lookupError, setLookupError] = useState("");
  const lookupVersion = useRef(0);
  const addressChanged = address.line1 !== depot.address.line1 || address.city !== depot.address.city ||
    address.state !== depot.address.state || address.postalCode !== depot.address.postalCode;
  const complete = Object.values(address).every(value => value.trim().length > 0);
  useEffect(() => {
    const version = ++lookupVersion.current;
    if (!addressChanged || !complete) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLookup("loading");
      fetch("/api/technicians/geocode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...address, metroId: depot.metroId }), signal: controller.signal })
        .then(response => readResponse(response, pinsResponse))
        .then(result => {
          if (controller.signal.aborted || version !== lookupVersion.current) return;
          const best = result.candidates.find(candidate => candidate.precision === "ROOFTOP") ?? result.candidates[0];
          if (best) { setPin({ lat: best.lat, lng: best.lng }); setLookup("done"); }
          else setLookup("error");
        }).catch(failure => { if (!controller.signal.aborted && version === lookupVersion.current) { setLookup("error"); setLookupError(errorMessage(failure)); } });
    }, LOOKUP_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [address, addressChanged, complete, depot.metroId]);
  function changeAddress(field: keyof Address, value: string) {
    ++lookupVersion.current; setLookupError(""); onAddressChange();
    setDraft(current => ({ ...current, address: { ...current.address, [field]: value } })); setPin(null); setConfirmed(false); setLookup("idle");
  }
  return <div className={styles.policyPanel}>
    {changedElsewhere && <ChangedElsewhere message="This depot's details changed elsewhere." onLoad={() => { loadLatest(); setPin(null); setConfirmed(false); setLookup("idle"); }} />}
    <div className={styles.field}><label htmlFor={`edit-name-${depot.id}`}>Depot Name</label><input id={`edit-name-${depot.id}`} className={styles.textInput} value={name} onChange={event => setName(event.target.value)} /></div>
    {!depot.hasSavedAddress && <p className={styles.mapStatus}>Saved address unavailable or incomplete. Enter the full address to add one.</p>}
    <div className={styles.fieldGrid4}>{(["line1", "city", "state", "postalCode"] as const).map(field =>
      <div className={styles.field} key={field}><label htmlFor={`edit-${depot.id}-${field}`}>{({ line1: "Street Address", city: "City", state: "State", postalCode: "Postal Code" })[field]}</label>
        <input id={`edit-${depot.id}-${field}`} className={styles.textInput} value={address[field]} onChange={event => changeAddress(field, event.target.value)} /></div>)}</div>
    {addressChanged && <div className={styles.mapSection}>
      <p className={ui.sectionLabel}>Confirm New Depot Pin</p>
      {lookup === "loading" && <p>Locating address...</p>}
      {lookup === "error" && <p role="alert">{lookupError || "No verified pin found for this address."}</p>}
      {pin && <><div className={styles.mapBoxWrap}><DepotPinMap lat={pin.lat} lng={pin.lng} metroId={depot.metroId} onDrag={(lat, lng) => { setPin({ lat, lng }); setConfirmed(false); }} /></div>
        <button type="button" className={ui.button} onClick={() => setConfirmed(true)}>Confirm Pin</button>
        {confirmed && <span className={styles.mapStatus}>Pin Confirmed</span>}</>}
    </div>}
    {error && <p role="alert" className={styles.errorMessage}>{error}</p>}
    <div className={styles.policyRow}><button type="button" className={ui.button} onClick={onCancel}>Cancel</button>
      <button type="button" className={`${ui.button} ${ui.buttonBrand}`} disabled={busy || changedElsewhere || !name.trim() || (addressChanged && (!complete || !pin || !confirmed))}
        onClick={() => void onSave({ name, ...(addressChanged && pin ? { address, confirmedPin: pin } : {}) })}>Save Depot Details</button></div>
  </div>;
}

function DepotRow({ depot, metroName, editing, busy, error, onToggleEdit, onEditDetails, onSave }: {
  depot: Depot; metroName: string; editing: boolean; busy: boolean; error: string | null;
  onToggleEdit: () => void; onEditDetails: () => void; onSave: (depot: Depot, departure: Anchor, returnTo: Anchor) => Promise<void>;
}) {
  // The policy being edited follows the saved one: after a save, or a change made elsewhere to an untouched editor, it
  // starts from the new policy; an edited one keeps its choice and says the policy changed.
  const savedPolicy = { departure: depot.upcomingPolicy?.departure ?? depot.departure, returnTo: depot.upcomingPolicy?.returnTo ?? depot.returnTo };
  const { draft, setDraft, changedElsewhere, loadLatest } = useSyncedDraft(savedPolicy, savedPolicy);
  const { departure, returnTo } = draft;
  const setDeparture = (value: Anchor) => setDraft(current => ({ ...current, departure: value }));
  const setReturnTo = (value: Anchor) => setDraft(current => ({ ...current, returnTo: value }));

  return (
    <div className={editing ? styles.depotRowExpanded : styles.depotRow}>
      <div style={{ display: "flex", alignItems: "center" }}>
        <span className={`${styles.depotName} ${styles.colName}`}>{depot.name}</span>
        <span className={`${styles.depotDetail} ${styles.colMetro}`}>{metroName}</span>
        <span className={`${styles.depotDetail} ${styles.colTech}`}>{depot.technicianCount} active</span>
        <span className={styles.colDeparture}><AnchorPill value={depot.departure} /></span>
        <span className={styles.colReturn}><AnchorPill value={depot.returnTo} /></span>
        <span className={styles.colActions}>
          <button type="button" className={styles.editButton} onClick={onEditDetails}>Edit Details</button>
          <button type="button" className={`${styles.editButton} ${editing ? styles.editButtonOn : ""}`} onClick={onToggleEdit}>
            {editing ? "Editing Policy" : "Edit Policy"}
          </button>
        </span>
      </div>
      {depot.upcomingPolicy && <p className={styles.upcomingNote}>Scheduled {depot.upcomingPolicy.effectiveDate}: {depot.upcomingPolicy.departure} departure, {depot.upcomingPolicy.returnTo} return</p>}
      {editing && (
        <div className={styles.policyPanel}>
          <p className={ui.sectionLabel} style={{ marginBottom: "var(--space-5)" }}>Current policy from {depot.policyEffectiveDate}: {depot.departure} departure, {depot.returnTo} return</p>
          {changedElsewhere && <ChangedElsewhere message="This depot's policy changed elsewhere." onLoad={loadLatest} />}
          {depot.upcomingPolicy && <p className={ui.sectionLabel}>Scheduled for {depot.upcomingPolicy.effectiveDate}: {depot.upcomingPolicy.departure} departure, {depot.upcomingPolicy.returnTo} return. Saving replaces this scheduled policy.</p>}
          <div className={styles.policyRow}>
            <div className={styles.anchorGroup}>
              <AnchorToggle label="Departure" value={departure} onChange={setDeparture} />
              <AnchorToggle label="Return" value={returnTo} onChange={setReturnTo} />
            </div>
            <div style={{ display: "flex", gap: "var(--space-4)" }}>
              <button type="button" className={ui.button} onClick={onToggleEdit}>Cancel</button>
              <button type="button" className={`${ui.button} ${ui.buttonBrand}`}
                disabled={busy || changedElsewhere || (departure === savedPolicy.departure && returnTo === savedPolicy.returnTo)}
                onClick={() => void onSave(depot, departure, returnTo)}>
                Save Policy Change
              </button>
            </div>
          </div>
          <div className={styles.cutoffNote}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 9v4M12 16.5h.01" /><path d="M10.3 4.5L2.9 18a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.5a2 2 0 0 0-3.4 0z" /></svg>
            <span>{depot.upcomingPolicy ? `This edit replaces the policy on ${depot.upcomingPolicy.effectiveDate}.` : "New policy takes effect today before 6:00 AM CT, or tomorrow after the cutoff."} Booked days on or after that date are replanned.</span>
          </div>
          {error && <p role="alert" className={styles.errorMessage}>{error}</p>}
        </div>
      )}
    </div>
  );
}

function AnchorPill({ value }: { value: Anchor }) {
  return <span className={`${ui.pill} ${value === "DEPOT" ? ui.pillBrand : ui.pillNeutral}`}>{value === "DEPOT" ? "Depot" : "Home"}</span>;
}
