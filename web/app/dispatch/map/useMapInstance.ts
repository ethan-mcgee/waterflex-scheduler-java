"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { maplibregl } from "@/lib/maplibre";
import { mapStyle } from "@/lib/localMapStyle";
import { useMapView } from "@/app/portal/MapViewContext";
import { boxBounds, boxKey, FIT_MAX_ZOOM, FIT_PADDING, type FitBox } from "@/lib/mapFitCore";
import { areaOf, tilesOf } from "@/lib/mapView";
import { limitBox, pointBox } from "@/lib/mapLimitsCore";
import { limitMap, releaseMap } from "@/app/dispatch/map/mapLimits";
import { satelliteForNewMap, watchSatellite } from "@/app/dispatch/map/satelliteFallback";


/**
 * One MapLibre map for the life of its container, on Google's satellite imagery when the portal offers it, else on the
 * metro's streets (without them when this portal serves no tile set for the metro: `streets` is then false).
 * `satellite` says whether imagery is drawn now; it turns false for good when the map falls back to streets. It opens
 * framing `opening` as the fit button would, read once, when the map is made, or with nothing to frame on the client's
 * main branch at a city-wide zoom; later views move the camera themselves, so a re-render never rebuilds the map or
 * refetches its tiles. It is kept inside the metro's coverage, widened to take in what it opened on (mapLimits.ts).
 */
export function useMapInstance(container: RefObject<HTMLDivElement | null>, opening: FitBox | null, metroId: string):
  { map: maplibregl.Map | null; loaded: boolean; streets: boolean; satellite: boolean; fellBack: boolean } {
  const view = useMapView();
  const tilesUrl = tilesOf(view, metroId);
  const area = areaOf(view, metroId);
  // The map is rebuilt only for another metro's tiles or coverage, keyed by value: a refreshed portal shell, or this
  // map's own fallback pausing imagery in the tab, never rebuilds it. Imagery is read when the map is made.
  const areaKey = boxKey(area);
  const latest = useRef({ view, area });
  useLayoutEffect(() => { latest.current = { view, area }; });
  const [satelliteShown, setSatelliteShown] = useState(false);
  const [fellBack, setFellBack] = useState(false);
  const initialBox = useRef(opening);
  const initialCenter = useRef(view.center);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const box = initialBox.current, center = initialCenter.current;
    const { view: shownView, area: shownArea } = latest.current;
    const satellite = satelliteForNewMap(shownView, shownArea);
    const created = new maplibregl.Map({ container: element, style: mapStyle(tilesUrl, satellite, window.location.origin),
      ...(box !== null ? { bounds: boxBounds(box), fitBoundsOptions: { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM } }
        : center !== null ? { center, zoom: 10 } : { center: [-98.5, 39.5], zoom: 3 }),
      // The map's frame draws the tile credit itself, as MapCredit, and its zoom and fit buttons, as MapControls.
      attributionControl: false });
    created.on("load", () => setLoaded(true));
    limitMap(created, shownArea === null ? null
      : limitBox(shownArea, box === null ? [] : [pointBox([box.west, box.south]), pointBox([box.east, box.north])]));
    const unwatch = satellite === null ? () => {} : watchSatellite(created, () => setFellBack(true));
    setSatelliteShown(satellite !== null);
    setMap(created);
    return () => {
      unwatch();
      releaseMap(created);
      setSatelliteShown(false);
      setLoaded(false);
      setFellBack(false);
      setMap(null);
      created.remove();
    };
  }, [container, tilesUrl, areaKey]);
  return { map, loaded, streets: tilesUrl !== null, satellite: satelliteShown && !fellBack, fellBack };
}
