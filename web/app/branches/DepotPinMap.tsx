"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { maplibregl } from "@/lib/maplibre";
import MapControls from "@/app/dispatch/map/MapControls";
import MapCredit from "@/app/dispatch/MapCredit";
import { z } from "zod";
import { mapStyle } from "@/lib/localMapStyle";
import { areaOf, tilesOf } from "@/lib/mapView";
import { boxKey } from "@/lib/mapFitCore";
import { limitBox, pointBox } from "@/lib/mapLimitsCore";
import { allowBox, limitMap, releaseMap } from "@/app/dispatch/map/mapLimits";
import { useMapView } from "@/app/portal/MapViewContext";
import { isSatelliteError, satelliteForNewMap, watchSatellite } from "@/app/dispatch/map/satelliteFallback";

const tileMetadata = z.object({ bounds: z.tuple([
  z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90),
  z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90),
]).refine(([west, south, east, north]) => west < east && south < north) });

/** A draggable pin on the metro's streets: a depot's metro, or for a technician's home the client's main metro. */
export default function DepotPinMap({ lat, lng, metroId, onDrag, requireInteractive = false, onAvailableChange }: {
  lat: number;
  lng: number;
  /** Omitted: the active client's main metro. */
  metroId?: string;
  onDrag: (lat: number, lng: number) => void;
  requireInteractive?: boolean;
  onAvailableChange?: (available: boolean) => void;
}) {
  const view = useMapView();
  const tilesUrl = tilesOf(view, metroId ?? view.mainMetroId);
  // The metro's coverage, which the map stays inside (widened for a pin past it) and outside which it asks for no
  // imagery. The map is rebuilt only for another metro's coverage, keyed by value, so a fallback or a refreshed shell
  // never rebuilds it; Google's imagery is read when the map is made. Whether the map is available still depends on
  // the street tiles' coverage, never on the imagery.
  const area = areaOf(view, metroId ?? view.mainMetroId);
  const areaKey = boxKey(area);
  const latestView = useRef({ view, area });
  useLayoutEffect(() => { latestView.current = { view, area }; });
  const [satelliteShown, setSatelliteShown] = useState(false);
  const element = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  // The map once made, for its zoom buttons; the handlers below keep using the ref.
  const [shownMap, setShownMap] = useState<maplibregl.Map | null>(null);
  const initialPosition = useRef({ lat, lng });
  const [bounds, setBounds] = useState<[number, number, number, number] | null>(null);
  const [metadataLoaded, setMetadataLoaded] = useState(false);
  const onDragRef = useRef(onDrag);
  const availableRef = useRef(onAvailableChange);
  // The map's handlers read the latest callbacks; refresh them after each commit, never during render.
  useLayoutEffect(() => { onDragRef.current = onDrag; availableRef.current = onAvailableChange; });

  useEffect(() => {
    const controller = new AbortController();
    // A metro this portal serves no tiles for has no map; the pin is then confirmed without one, as when tiles are down.
    (tilesUrl === null ? Promise.reject(new Error("No tiles for this metro")) : fetch(`${tilesUrl}.json`, { signal: controller.signal }))
      .then(response => { if (!response.ok) throw new Error("Tiles unavailable"); return response.json() as Promise<unknown>; })
      .then(raw => { const parsed = tileMetadata.parse(raw); if (!controller.signal.aborted) setBounds(parsed.bounds); })
      .catch(() => { if (!controller.signal.aborted) setBounds(null); })
      .finally(() => { if (!controller.signal.aborted) setMetadataLoaded(true); });
    return () => controller.abort();
  }, [tilesUrl]);

  const mapAvailable = bounds != null && lng >= bounds[0] && lng <= bounds[2] && lat >= bounds[1] && lat <= bounds[3];

  useEffect(() => {
    if (!element.current || !mapAvailable || tilesUrl === null) return;
    const { view: shownView, area: shownArea } = latestView.current;
    const satellite = satelliteForNewMap(shownView, shownArea);
    const map = new maplibregl.Map({ container: element.current, style: mapStyle(tilesUrl, satellite, window.location.origin),
      center: [initialPosition.current.lng, initialPosition.current.lat], zoom: 15,
      // The frame draws the tile credit as the portal's folding "i", closed at the start like every other map.
      attributionControl: false });
    map.on("load", () => availableRef.current?.(true));
    // Imagery that fails falls back to the streets (watchSatellite); only the streets failing makes the map unavailable.
    map.on("error", event => { if (!isSatelliteError(event)) availableRef.current?.(false); });
    const unwatch = satellite === null ? () => {} : watchSatellite(map, () => setSatelliteShown(false));
    limitMap(map, shownArea === null ? null : limitBox(shownArea, [pointBox([initialPosition.current.lng, initialPosition.current.lat])]));
    setSatelliteShown(satellite !== null);
    const marker = new maplibregl.Marker({ color: "#1558a6", draggable: true }).setLngLat([initialPosition.current.lng, initialPosition.current.lat]).addTo(map);
    marker.on("dragend", () => {
      const position = marker.getLngLat();
      onDragRef.current(position.lat, position.lng);
    });
    mapRef.current = map;
    markerRef.current = marker;
    setShownMap(map);
    return () => {
      unwatch();
      releaseMap(map);
      setSatelliteShown(false);
      setShownMap(null);
      availableRef.current?.(false);
      marker.remove();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, [mapAvailable, tilesUrl, areaKey]);

  useEffect(() => {
    const map = mapRef.current, marker = markerRef.current;
    if (!map || !marker) return;
    marker.setLngLat([lng, lat]);
    // A pin nudged within view glides there; a new address elsewhere jumps, so no tiles are loaded along the way.
    allowBox(map, pointBox([lng, lat]));
    if (map.getBounds().contains([lng, lat])) map.easeTo({ center: [lng, lat] });
    else map.jumpTo({ center: [lng, lat] });
  }, [lat, lng]);

  return <div style={{ position: "relative", width: "100%", height: "100%" }}>
    {mapAvailable ? <div ref={element} style={{ width: "100%", height: "100%" }} /> :
      <div role="status" style={{ padding: "var(--space-8)", textAlign: "center" }}>
        {metadataLoaded ? requireInteractive ? "Map tiles are unavailable at this address. Home pin placement is blocked until the map is available." : "Map tiles are unavailable at this address. You can still confirm the located pin." : "Checking map coverage..."}
        <br />Pin: {lat.toFixed(6)}, {lng.toFixed(6)}
      </div>}
    {mapAvailable && <><MapControls map={shownMap} size="compact" /><MapCredit map={shownMap} satellite={satelliteShown} /></>}
  </div>;
}
