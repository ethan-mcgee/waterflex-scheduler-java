"use client";

import { useEffect, useRef, useState } from "react";
import { maplibregl } from "@/lib/maplibre";
import { mapStyle } from "@/lib/localMapStyle";
import { areaOf, tilesOf } from "@/lib/mapView";
import { limitBox, pointBox } from "@/lib/mapLimitsCore";
import MapControls from "@/app/dispatch/map/MapControls";
import MapCredit from "@/app/dispatch/MapCredit";
import { limitMap, releaseMap } from "@/app/dispatch/map/mapLimits";
import { isSatelliteError, satelliteForNewMap, watchSatellite } from "@/app/dispatch/map/satelliteFallback";
import { useMapView } from "@/app/portal/MapViewContext";
import type { NearbyCustomer, NeighbourKind } from "@/lib/accountLookup";
import styles from "../customers.module.css";

interface Point { lat: number; lng: number }
const NO_NEIGHBOURS: readonly (NearbyCustomer & { shownAs?: NeighbourKind })[] = [];
const PIN_COLOR = "#0c59b3";
const ZOOM = 14;

/**
 * Where a customer is, on the client's own streets or imagery, with the customers near them when the page asks for
 * them; pressing a neighbour's pin calls `onSelect`. A region this portal serves no map for says so.
 */
export default function CustomerMap({ pin, label, neighbours = NO_NEIGHBOURS, selected = null, onSelect }: {
  pin: Point; label: string; neighbours?: readonly (NearbyCustomer & { shownAs?: NeighbourKind })[]; selected?: string | null; onSelect?: (accountNumber: string) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const view = useMapView();
  const tilesUrl = tilesOf(view, view.mainMetroId);
  const [area] = useState(() => areaOf(view, view.mainMetroId));
  // Read once, so a fallback to streets or a refreshed page never rebuilds the map.
  const [satellite] = useState(() => satelliteForNewMap(view, area));
  const [satelliteShown, setSatelliteShown] = useState(satellite !== null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [failed, setFailed] = useState(false);
  const { lat, lng } = pin;
  const select = useRef(onSelect);
  useEffect(() => { select.current = onSelect; }, [onSelect]);

  useEffect(() => {
    if (tilesUrl === null || element.current === null) return;
    const made = new maplibregl.Map({ container: element.current, style: mapStyle(tilesUrl, satellite, window.location.origin), attributionControl: false, center: [lng, lat], zoom: ZOOM });
    limitMap(made, area === null ? null : limitBox(area, [pointBox([lng, lat])]));
    const unwatch = satellite === null ? () => {} : watchSatellite(made, () => setSatelliteShown(false));
    // A failed tile counts as loaded, so the map is unavailable when it comes to rest after a failure with nothing
    // drawn. A failure alone draws nothing, so it asks for a repaint to have the map come to rest again.
    let erred = false;
    made.on("error", event => { if (isSatelliteError(event)) return; erred = true; made.triggerRepaint(); });
    made.on("idle", () => setFailed(erred && made.queryRenderedFeatures().length === 0));
    const marker = new maplibregl.Marker({ color: PIN_COLOR, scale: 1.2 }).setLngLat([lng, lat]).addTo(made);
    // Over the neighbours, but letting a press through to one right beside the customer.
    marker.getElement().style.zIndex = "2";
    marker.getElement().style.pointerEvents = "none";
    setMap(made);
    return () => { unwatch(); marker.remove(); releaseMap(made); made.remove(); setMap(null); };
  }, [tilesUrl, satellite, area, lat, lng]);

  useEffect(() => {
    if (map === null) return;
    const markers = neighbours.map(customer => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = styles.neighbour ?? "";
      button.setAttribute("aria-label", `${customer.name ?? "Name not given"}, account ${customer.accountNumber}`);
      button.dataset.neighbour = customer.accountNumber;
      if (customer.shownAs !== undefined) button.dataset.kind = customer.shownAs;
      if (customer.accountNumber === selected) button.dataset.selected = "";
      button.addEventListener("click", event => { event.stopPropagation(); select.current?.(customer.accountNumber); });
      return new maplibregl.Marker({ element: button, anchor: "bottom" }).setLngLat([customer.location.lng, customer.location.lat]).addTo(map);
    });
    return () => { for (const marker of markers) marker.remove(); };
  }, [map, neighbours, selected]);

  // Choosing neighbors shows them all: the map draws back once when one of them stands outside it, and is then the user's to move.
  const near = useRef(neighbours);
  useEffect(() => { near.current = neighbours; }, [neighbours]);
  const shown = neighbours.map(customer => customer.accountNumber).join(" ");
  useEffect(() => {
    if (map === null || shown === "") return;
    const bounds = map.getBounds(), points = near.current.map(customer => customer.location);
    if (points.every(point => bounds.contains([point.lng, point.lat]))) return;
    const all = new maplibregl.LngLatBounds([lng, lat], [lng, lat]);
    for (const point of points) all.extend([point.lng, point.lat]);
    map.fitBounds(all, { padding: 56, maxZoom: ZOOM, animate: false });
  }, [map, shown, lat, lng]);

  return (
    <div className={styles.map}>
      <div ref={element} className={styles.mapCanvas} aria-label={label} role="region" />
      {tilesUrl === null || failed ? <p className={styles.mapNote} role="status">The map is not available right now.</p> : null}
      <MapControls map={map} size="compact" />
      <MapCredit map={map} satellite={satelliteShown} />
    </div>
  );
}
