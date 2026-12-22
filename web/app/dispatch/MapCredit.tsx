"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { z } from "zod";
import { MAP_CREDIT } from "@/lib/localMapStyle";
import styles from "@/app/dispatch/dispatch.module.css";

const attribution = z.object({ copyright: z.string() });
/** Google's credit is asked for once the map has stopped moving for this long, not on every frame of a drag. */
const SETTLE_MS = 500;

/**
 * Google's credit while a map draws its satellite imagery: Google's outlined logo and the imagery credit Google gives for
 * the area in view, drawn straight on the imagery in the lower right, as Google's terms ask. The credit shows in full
 * where it fits on one line beside the logo. Where it does not, "Data Sources" stands in for it and opens it in full, the
 * form Google gives for a map too small for the credit. The logo always shows; until Google answers, it stands alone.
 */
function GoogleCredit({ map }: { map: MapLibreMap }) {
  const [copyright, setCopyright] = useState<string | null>(null);
  const [fits, setFits] = useState(true);
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const logo = useRef<HTMLSpanElement>(null);
  const full = useRef<HTMLSpanElement>(null);
  const credited = copyright !== null && copyright !== "";
  // The full credit stays in the page, hidden where it does not fit, so it is measured at its own width. The observer
  // answers once at the start, then when the map, the legend beside the credit or the credit's own text changes size.
  useLayoutEffect(() => {
    const line = row.current, mark = logo.current, text = full.current;
    if (line === null || mark === null || text === null) return;
    const observer = new ResizeObserver(() => {
      const fit = mark.offsetWidth + text.offsetWidth <= line.clientWidth;
      setFits(fit);
      if (fit) setOpen(false);
    });
    observer.observe(line);
    observer.observe(text);
    return () => observer.disconnect();
  }, [credited]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let request: AbortController | null = null;
    const ask = () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const bounds = map.getBounds(), clampLng = (lng: number) => Math.max(-180, Math.min(180, lng));
      const query = new URLSearchParams({ zoom: String(Math.max(0, Math.min(22, Math.round(map.getZoom())))),
        north: String(Math.min(90, bounds.getNorth())), south: String(Math.max(-90, bounds.getSouth())),
        east: String(clampLng(bounds.getEast())), west: String(clampLng(bounds.getWest())) });
      void fetch(`/api/map/satellite/attribution?${query}`, { signal: controller.signal })
        .then(async response => response.ok ? attribution.parse(await response.json()).copyright : null)
        // A credit Google would not give leaves the last one shown; the logo is always there.
        .then(next => { if (!controller.signal.aborted && next !== null) setCopyright(next); })
        .catch(() => {});
    };
    const settled = () => { if (timer !== null) clearTimeout(timer); timer = setTimeout(ask, SETTLE_MS); };
    settled();
    map.on("moveend", settled);
    return () => { map.off("moveend", settled); if (timer !== null) clearTimeout(timer); request?.abort(); };
  }, [map]);
  return <div ref={row} className={styles.googleCredit}>
    <span ref={logo} className={styles.googleLogo} role="img" aria-label="Google Maps" />
    {credited && <span ref={full} className={styles.googleCopyright} data-hidden={fits ? undefined : ""}>{copyright}</span>}
    {credited && !fits && <button type="button" className={styles.googleSources} aria-expanded={open} onClick={() => setOpen(!open)}>Data Sources</button>}
    {credited && open && <p className={styles.googleSourcesCard} onClick={() => setOpen(false)}>{copyright}</p>}
  </div>;
}

/**
 * The map's credit in its lower right. Over satellite imagery it is Google's (`GoogleCredit`). Over the portal's
 * streets it is a small "i" that opens the tiles' credit to its left; a click on the open credit, or on the "i" again,
 * closes it. Every street map starts with it closed.
 */
export default function MapCredit({ map = null, satellite = false }: { map?: MapLibreMap | null; satellite?: boolean }) {
  const [open, setOpen] = useState(false);
  if (satellite && map !== null) return <GoogleCredit map={map} />;
  return <div className={styles.creditShadow}>
    <div className={styles.credit} data-open={open ? "" : undefined}>
      <button type="button" className={styles.creditButton} aria-label="Map credits" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="6.5" r="1.9" fill="currentColor" /><path d="M12 11v8" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>
      </button>
      <p className={styles.creditText} inert={!open} onClick={() => setOpen(false)}>{MAP_CREDIT}</p>
    </div>
  </div>;
}
