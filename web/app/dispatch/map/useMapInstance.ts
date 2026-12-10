"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { maplibregl } from "@/lib/maplibre";
import { localMapStyle } from "@/lib/localMapStyle";
import { boxBounds, FIT_MAX_ZOOM, FIT_PADDING, type FitBox } from "@/lib/mapFitCore";

/** Where a map with nothing to frame opens: Omaha, the service area's center, at a city-wide zoom. */
const DEFAULT_CENTER: [number, number] = [-95.9345, 41.2565];

/**
 * One MapLibre map for the life of its container. It opens framing `opening` as the fit button would, read once, when
 * the map is made; later views move the camera themselves, so a re-render never rebuilds the map or refetches its tiles.
 */
export function useMapInstance(container: RefObject<HTMLDivElement | null>, opening: FitBox | null): { map: maplibregl.Map | null; loaded: boolean } {
  const initialBox = useRef(opening);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const box = initialBox.current;
    const created = new maplibregl.Map({ container: element, style: localMapStyle,
      ...(box === null ? { center: DEFAULT_CENTER, zoom: 10 } : { bounds: boxBounds(box), fitBoundsOptions: { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM } }),
      // The map's frame draws the tile credit itself, as MapCredit, and its zoom and fit buttons, as MapControls.
      attributionControl: false });
    created.on("load", () => setLoaded(true));
    setMap(created);
    return () => {
      setLoaded(false);
      setMap(null);
      created.remove();
    };
  }, [container]);
  return { map, loaded };
}
