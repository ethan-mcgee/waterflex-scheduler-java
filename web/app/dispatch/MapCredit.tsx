"use client";

import { useEffect, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { z } from "zod";
import { MAP_CREDIT } from "@/lib/localMapStyle";
import styles from "@/app/dispatch/dispatch.module.css";

const attribution = z.object({ copyright: z.string() });
/** Google's credit is asked for once the map has stopped moving for this long, not on every frame of a drag. */
const SETTLE_MS = 500;

/**
 * Google's credit while a map draws its satellite imagery, straight on the imagery: in the upper right of the route maps
 * and the lower left of the small ones. Google's outlined logo always shows, and "Data Sources" opens the imagery credit
 * Google gives for the area in view. The logo stands alone until Google answers, and where Google names no source, as it
 * often does zoomed out.
 */
function GoogleCredit({ map }: { map: MapLibreMap }) {
  const [copyright, setCopyright] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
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
  return <div className={styles.googleCredit}>
    <span className={styles.googleLogo} role="img" aria-label="Google Maps" />
    {copyright !== null && copyright !== "" && <>
      <button type="button" className={styles.googleSources} aria-expanded={open} onClick={() => setOpen(!open)}>Data Sources</button>
      {open && <p className={styles.googleSourcesCard} onClick={() => setOpen(false)}>{copyright}</p>}
    </>}
  </div>;
}

/**
 * The map's credit. Over satellite imagery it is Google's (`GoogleCredit`). Over the portal's streets it is a small "i"
 * in the lower right that opens the tiles' credit to its left; a click on the open credit, or on the "i" again, closes
 * it. Every street map starts with it closed.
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
