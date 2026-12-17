"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { maplibregl } from "@/lib/maplibre";
import MapCredit from "@/app/dispatch/MapCredit";
import MapControls from "@/app/dispatch/map/MapControls";
import { z } from "zod";
import { bookingLocationResponse } from "@/lib/contracts";
import { mapStyle } from "@/lib/localMapStyle";
import { areaOf, tilesOf } from "@/lib/mapView";
import { limitBox, pointBox } from "@/lib/mapLimitsCore";
import { allowBox, limitMap, releaseMap } from "@/app/dispatch/map/mapLimits";
import { useMapView } from "@/app/portal/MapViewContext";
import { isSatelliteError, satelliteForNewMap, watchSatellite } from "@/app/dispatch/map/satelliteFallback";

export type ServiceArea = z.infer<typeof bookingLocationResponse>["serviceArea"];
export type PinCandidate = z.infer<typeof bookingLocationResponse>["candidates"][number];
type Point = { lat: number; lng: number };
type Bounds = { west: number; south: number; east: number; north: number };
const tileMetadata = z.object({ bounds: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
  .refine(b => b[0] < b[2] && b[1] < b[3] && b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90) });

/** Whether the pin can be trusted from the map: its tiles are still coming, are drawn, or could not be had. */
export type MapStatus = "loading" | "ready" | "unavailable";

/** Where the map shows the pin: framed by its candidate's bounds when it has them. A new `key` jumps there. */
export interface MapFocus { key: number; pin: Point; bounds: Bounds | null }

const PIN_ZOOM = 16;

/** The depots' service circles, drawn as real circles rather than their bounding box. */
function coverage(area: ServiceArea | null) {
  return { type: "FeatureCollection" as const, features: (area?.circles ?? []).map(circle => {
    const angular = circle.radiusMi / 3958.8, latitude = circle.lat * Math.PI / 180, longitude = circle.lng * Math.PI / 180;
    const coordinates = Array.from({ length: 97 }, (_, index) => {
      const bearing = index * 2 * Math.PI / 96;
      const lat = Math.asin(Math.sin(latitude) * Math.cos(angular) + Math.cos(latitude) * Math.sin(angular) * Math.cos(bearing));
      const lng = longitude + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(latitude), Math.cos(angular) - Math.sin(latitude) * Math.sin(lat));
      return [lng * 180 / Math.PI, lat * 180 / Math.PI];
    });
    return { type: "Feature" as const, properties: {}, geometry: { type: "Polygon" as const, coordinates: [coordinates] } };
  }) };
}

const box = (bounds: Bounds): [[number, number], [number, number]] => [[bounds.west, bounds.south], [bounds.east, bounds.north]];

/**
 * The service location map of the new work order window. It is made once and stays up: before an address is found it
 * shows the area the tiles cover, and each address found jumps straight to its pin, with no flight across the map.
 * The pin can be dragged, or placed by a click, unless `onPlace` is null, as for a WaterFlex account's own location.
 * It says whether it is loading, ready or unavailable; only an unavailable map needs saying in words.
 */
export default function AddressPinMap({ area, pin, focus, onPlace, onStatusChange }: {
  area: ServiceArea | null; pin: Point | null; focus: MapFocus | null;
  onPlace: ((point: Point) => void) | null; onStatusChange: (status: MapStatus) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  // The active client's region; a region this portal serves no tiles for has no map, never another region's.
  const view = useMapView();
  const tilesUrl = tilesOf(view, view.mainMetroId);
  // Google's imagery when the portal offers it, read once so a fallback or a refreshed shell never rebuilds the map.
  // Whether the pin can be placed still depends on the street tiles' coverage below, never on the imagery.
  // The client's coverage, which the map stays inside (widened for an address found past it) and outside which it asks
  // for no imagery. Read once, like the imagery, since the window's metro does not change while it is open.
  const [mapArea] = useState(() => areaOf(view, view.mainMetroId));
  const [satellite] = useState(() => satelliteForNewMap(view, mapArea));
  const [satelliteShown, setSatelliteShown] = useState(satellite !== null);
  // The map once made, for its zoom buttons; the handlers below keep using the ref.
  const [shownMap, setShownMap] = useState<maplibregl.Map | null>(null);
  const latest = useRef({ onPlace, onStatusChange, pin, area, focus });
  // The map's handlers read the latest props; refresh them after each commit, never during render.
  useLayoutEffect(() => { latest.current = { onPlace, onStatusChange, pin, area, focus }; });
  const jumped = useRef<number | null>(null);
  const loaded = useRef(false);

  /** Puts the pin where it is now, draggable unless the map is read-only; or takes it away. */
  const drawPin = (map: maplibregl.Map, point: Point | null) => {
    if (point === null) { markerRef.current?.remove(); markerRef.current = null; return; }
    if (markerRef.current !== null) { markerRef.current.setLngLat([point.lng, point.lat]); return; }
    const marker = new maplibregl.Marker({ color: "#1558a6", draggable: latest.current.onPlace !== null }).setLngLat([point.lng, point.lat]).addTo(map);
    marker.on("dragend", () => {
      const moved = marker.getLngLat();
      latest.current.onPlace?.({ lat: moved.lat, lng: moved.lng });
    });
    markerRef.current = marker;
  };

  useEffect(() => {
    const controller = new AbortController();
    let map: maplibregl.Map | null = null;
    let unwatch = () => {};
    let status: MapStatus | null = null;
    const report = (next: MapStatus) => { if (next !== status) { status = next; latest.current.onStatusChange(next); } };
    report("loading");
    async function initialize() {
      try {
        if (tilesUrl === null) throw new Error("Map unavailable");
        const res = await fetch(`${tilesUrl}.json`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if (!res.ok) throw new Error("Map unavailable");
        const metadata = tileMetadata.parse(await res.json());
        if (controller.signal.aborted || !element.current) return;
        const [west, south, east, north] = metadata.bounds;
        const { focus: first, area: shown } = latest.current;
        // It opens on the pin when one is already known, so it never flies there.
        const initial = first !== null
          ? first.bounds !== null ? { bounds: box(first.bounds), fitBoundsOptions: { padding: 40, maxZoom: PIN_ZOOM } } : { center: [first.pin.lng, first.pin.lat] as [number, number], zoom: PIN_ZOOM }
          : { bounds: box(shown?.bounds ?? { west, south, east, north }), fitBoundsOptions: { padding: 20 } };
        jumped.current = first?.key ?? null;
        map = new maplibregl.Map({ container: element.current, style: mapStyle(tilesUrl, satellite, window.location.origin), attributionControl: false, ...initial });
        mapRef.current = map;
        setShownMap(map);
        if (satellite !== null) unwatch = watchSatellite(map, () => setSatelliteShown(false));
        limitMap(map, mapArea === null ? null : limitBox(mapArea, [first === null ? null : first.bounds ?? pointBox([first.pin.lng, first.pin.lat])]));
        let failed = false;
        // Imagery that fails falls back to the streets (watchSatellite); only the streets failing makes the map unavailable.
        map.on("error", event => { if (isSatelliteError(event)) return; failed = true; report("unavailable"); });
        map.on("idle", () => {
          if (!map || failed) return;
          const p = latest.current.pin;
          const inside = !p || (p.lng >= west && p.lng <= east && p.lat >= south && p.lat <= north);
          report(!inside ? "unavailable" : map.areTilesLoaded() ? "ready" : "loading");
        });
        map.on("movestart", () => { if (!failed) report("loading"); });
        map.on("click", event => latest.current.onPlace?.({ lat: event.lngLat.lat, lng: event.lngLat.lng }));
        map.on("load", () => {
          if (!map) return;
          map.addSource("coverage", { type: "geojson", data: coverage(latest.current.area) });
          // A white edge keeps the service circle readable on satellite imagery.
          if (satellite !== null) map.addLayer({ id: "coverage-casing", type: "line", source: "coverage", paint: { "line-color": "#ffffff", "line-width": 4, "line-opacity": 0.85 } });
          map.addLayer({ id: "coverage", type: "line", source: "coverage", paint: { "line-color": "#1558a6", "line-width": 2 } });
          loaded.current = true;
          drawPin(map, latest.current.pin);
        });
      } catch { if (!controller.signal.aborted) report("unavailable"); }
    }
    void initialize();
    return () => {
      controller.abort(); unwatch(); loaded.current = false;
      markerRef.current?.remove(); markerRef.current = null; if (map !== null) releaseMap(map); map?.remove(); mapRef.current = null; setShownMap(null);
    };
  }, [tilesUrl, satellite, mapArea]);

  // A newly found service area redraws its circles on the map already up.
  useEffect(() => {
    const source = loaded.current ? mapRef.current?.getSource("coverage") : undefined;
    if (source instanceof maplibregl.GeoJSONSource) source.setData(coverage(area));
  }, [area]);

  // A pin dragged, clicked or chosen moves; the view stays where the dispatcher put it.
  useEffect(() => {
    const map = mapRef.current;
    if (map !== null && loaded.current) drawPin(map, pin);
  }, [pin]);

  // A new address found, or another of its matches chosen, jumps straight to its pin.
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || focus === null || jumped.current === focus.key) return;
    jumped.current = focus.key;
    // An address found past the coverage widens the map's limit, so the map can always show it.
    allowBox(map, focus.bounds ?? pointBox([focus.pin.lng, focus.pin.lat]));
    if (focus.bounds !== null) map.fitBounds(box(focus.bounds), { padding: 40, maxZoom: PIN_ZOOM, animate: false });
    else map.jumpTo({ center: [focus.pin.lng, focus.pin.lat], zoom: PIN_ZOOM });
  }, [focus]);

  // It fills the height the new work order window's location column gives it, and keeps a readable least.
  return <div style={{ position: "relative", height: "100%", minHeight: 180 }}>
    <div ref={element} aria-label="Service location map" style={{ width: "100%", height: "100%", minHeight: 180, borderRadius: 6 }} />
    <MapControls map={shownMap} size="compact" />
    <MapCredit map={shownMap} satellite={satelliteShown} />
  </div>;
}
