"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronDown, ChevronUp, MousePointer2 } from "lucide-react";
import styles from "@/app/dispatch/dispatch.module.css";
import { usePanelFold } from "@/app/work-orders/schedule/usePanelFold";

type Entry = { label: string; symbol: ReactNode };

const DEPOT_ICON = <svg aria-hidden="true" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z" /><rect x="6" y="10" width="12" height="12" /></svg>;

function Group({ label, entries }: { label: string; entries: readonly Entry[] }) {
  if (entries.length === 0) return null;
  return <div className={styles.legendGroup}>
    <span aria-hidden="true">{label}</span>
    <ul aria-label={label}>
      {entries.map(entry => <li key={entry.label}><span className={styles.legendSymbol} aria-hidden="true">{entry.symbol}</span>{entry.label}</li>)}
    </ul>
  </div>;
}

/**
 * The map's legend, folded to a "Legend" pill in the map's lower left until it is opened. The card grows out of the
 * pill and shrinks back into it; a click anywhere on the card closes it. The browser remembers whether it was last left
 * open, one choice for every map. It lists only what the map draws: routes, then places.
 */
export default function MapLegend({ currentRoute, homes, depot, changed }: { currentRoute: boolean; homes: boolean; depot: boolean; changed: boolean }) {
  const [open, setOpen] = usePanelFold("legend", "maps", false);
  const frame = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const collapse = useRef<HTMLButtonElement>(null);
  // The card folds down to the pill's own size, whatever the font makes it.
  useLayoutEffect(() => {
    if (frame.current === null || pill.current === null) return;
    frame.current.style.setProperty("--legend-pill-w", `${pill.current.offsetWidth}px`);
    frame.current.style.setProperty("--legend-pill-h", `${pill.current.offsetHeight}px`);
  }, []);
  // Focus follows to whichever of the two is shown, but only after a click on either.
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    (open ? collapse : pill).current?.focus();
  }, [open]);
  const toggle = (next: boolean) => { toggled.current = true; setOpen(next); };

  const routes: Entry[] = [{ label: "Technician's route", symbol: <span className={styles.legendLines}><i style={{ background: "#c2185b" }} /><i style={{ background: "#5e35b1" }} /><i style={{ background: "#00897b" }} /></span> }];
  if (currentRoute) routes.push({ label: "Current route", symbol: <svg width="18" height="5"><line x1="0" y1="3" x2="22" y2="3" stroke="#69766f" strokeWidth="2" strokeDasharray="4 3" /></svg> });
  if (changed) routes.push({ label: "Changed stop", symbol: <span className={styles.legendChanged} /> });
  const places: Entry[] = [];
  if (homes) places.push({ label: "Home", symbol: <span className={styles.legendHome}>AB</span> });
  if (depot) places.push({ label: "Depot", symbol: <span className={styles.legendDepot}>{DEPOT_ICON}</span> });

  return <div ref={frame} className={styles.legendFrame} data-open={open ? "" : undefined}>
    {/* The collapse button closes it by the same click, which reaches the card. */}
    <section className={styles.legendCard} aria-label="Map legend" inert={!open} onClick={() => toggle(false)}>
      <div className={styles.legendHead}>
        <strong>Legend</strong>
        <button ref={collapse} type="button" className={styles.legendCollapse} aria-label="Collapse legend" aria-expanded>
          <ChevronDown size={14} aria-hidden />
        </button>
      </div>
      <Group label="Routes" entries={routes} />
      <Group label="Places" entries={places} />
      <p className={styles.legendTip}><MousePointer2 size={12} aria-hidden />Click a pin or home for details</p>
    </section>
    <button ref={pill} type="button" className={styles.legendPill} aria-expanded={false} inert={open} onClick={() => toggle(true)}>
      Legend<ChevronUp size={14} aria-hidden />
    </button>
  </div>;
}
