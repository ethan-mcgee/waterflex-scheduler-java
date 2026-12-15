"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { maplibregl } from "@/lib/maplibre";
import { localMapStyle, NO_STREETS_STYLE } from "@/lib/localMapStyle";
import { useMapView } from "@/app/portal/MapViewContext";
import { boxBounds, FIT_MAX_ZOOM, FIT_PADDING, type FitBox } from "@/lib/mapFitCore";
import { tilesOf } from "@/lib/mapView";


/**
 * One MapLibre map for the life of its container, on the metro's streets (without them when this portal serves no tile
 * set for the metro: `streets` is then false). It opens framing `opening` as the fit button would, read once, when the
 * map is made, or with nothing to frame on the client's main branch at a city-wide zoom; later views move the camera
 * themselves, so a re-render never rebuilds the map or refetches its tiles.
 */
export function useMapInstance(container: RefObject<HTMLDivElement | null>, opening: FitBox | null, metroId: string):
  { map: maplibregl.Map | null; loaded: boolean; streets: boolean } {
  const view = useMapView();
  const tilesUrl = tilesOf(view, metroId);
  const initialBox = useRef(opening);
  const initialCenter = useRef(view.center);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const box = initialBox.current, center = initialCenter.current;
    const created = new maplibregl.Map({ container: element, style: tilesUrl === null ? NO_STREETS_STYLE : localMapStyle(tilesUrl),
      ...(box !== null ? { bounds: boxBounds(box), fitBoundsOptions: { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM } }
        : center !== null ? { center, zoom: 10 } : { center: [-98.5, 39.5], zoom: 3 }),
      // The map's frame draws the tile credit itself, as MapCredit, and its zoom and fit buttons, as MapControls.
      attributionControl: false });
    created.on("load", () => setLoaded(true));
    setMap(created);
    return () => {
      setLoaded(false);
      setMap(null);
      created.remove();
    };
  }, [container, tilesUrl]);
  return { map, loaded, streets: tilesUrl !== null };
}
