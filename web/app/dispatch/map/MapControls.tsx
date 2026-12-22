"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";
import { LocateFixed, Minus, Plus } from "lucide-react";
import type { Map as MapLibreMap } from "maplibre-gl";
import styles from "@/app/dispatch/dispatch.module.css";

/** Where the camera stands against the map's zoom range; "none" is no map yet, when neither zoom button works. */
type ZoomLimit = "within" | "min" | "max" | "none";

function zoomLimit(map: MapLibreMap | null): ZoomLimit {
  if (map === null) return "none";
  const zoom = map.getZoom();
  if (zoom >= map.getMaxZoom()) return "max";
  if (zoom <= map.getMinZoom()) return "min";
  return "within";
}

type Props = {
  map: MapLibreMap | null;
  /** "full" on the route maps; "compact" on the smaller address and depot pin maps. */
  size?: "full" | "compact";
  /** Frames the day on a route map. Omitted, there is no fit button, as on the pin maps. */
  onFit?: () => void;
  /** True when the map has nothing to frame, so the fit button would not move it. */
  fitDisabled?: boolean;
};

/**
 * The map's zoom and fit buttons: white pills in the lower right, stacked above the credit's "i" on a street map. A
 * button that cannot act (zoom in at the closest zoom, fit with nothing to frame) is marked aria-disabled rather than
 * disabled, so a keyboard user holding focus on it keeps their place as the zoom reaches its limit.
 */
export default function MapControls({ map, size = "full", onFit, fitDisabled = false }: Props) {
  const subscribe = useCallback((changed: () => void) => {
    if (map === null) return () => {};
    map.on("zoom", changed);
    return () => { map.off("zoom", changed); };
  }, [map]);
  const limit = useSyncExternalStore(subscribe, () => zoomLimit(map), () => "none");
  const inBlocked = limit === "max" || limit === "none", outBlocked = limit === "min" || limit === "none";
  const icon = size === "compact" ? 14 : 16;
  // Each press steps a whole level from where the last press was heading, so a quick double press zooms two levels rather
  // than one level from wherever the first press's ease had got to.
  const heading = useRef<number | null>(null);
  const step = (by: 1 | -1) => {
    if (map === null) return;
    const from = map.isZooming() && heading.current !== null ? heading.current : map.getZoom();
    const to = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), from + by));
    heading.current = to;
    map.zoomTo(to);
  };
  return <div className={`${styles.mapControls} ${size === "compact" ? styles.mapControlsCompact : ""}`}>
    <div className={styles.zoomPill} role="group" aria-label="Zoom">
      <button type="button" className={styles.mapControl} aria-label="Zoom in" title="Zoom in" aria-disabled={inBlocked}
        onClick={() => { if (!inBlocked) step(1); }}>
        <Plus size={icon} strokeWidth={2} aria-hidden="true" />
      </button>
      <span className={styles.zoomDivider} aria-hidden="true" />
      <button type="button" className={styles.mapControl} aria-label="Zoom out" title="Zoom out" aria-disabled={outBlocked}
        onClick={() => { if (!outBlocked) step(-1); }}>
        <Minus size={icon} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
    {onFit !== undefined && <button type="button" className={styles.mapControl} aria-label="Fit map to the day" title="Fit map to the day"
      aria-disabled={fitDisabled || map === null} onClick={() => { if (!fitDisabled && map !== null) onFit(); }}>
      <LocateFixed size={icon} strokeWidth={2} aria-hidden="true" />
    </button>}
  </div>;
}
