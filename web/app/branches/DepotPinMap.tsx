"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { maplibregl } from "@/lib/maplibre";
import MapControls from "@/app/dispatch/map/MapControls";
import MapCredit from "@/app/dispatch/MapCredit";
import { z } from "zod";
import { localMapStyle } from "@/lib/localMapStyle";

const tileMetadata = z.object({ bounds: z.tuple([
  z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90),
  z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90),
]).refine(([west, south, east, north]) => west < east && south < north) });

export default function DepotPinMap({ lat, lng, onDrag, requireInteractive = false, onAvailableChange }: {
  lat: number;
  lng: number;
  onDrag: (lat: number, lng: number) => void;
  requireInteractive?: boolean;
  onAvailableChange?: (available: boolean) => void;
}) {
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
    fetch("http://localhost:8083/omaha.json", { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error("Tiles unavailable"); return response.json() as Promise<unknown>; })
      .then(raw => { const parsed = tileMetadata.parse(raw); if (!controller.signal.aborted) setBounds(parsed.bounds); })
      .catch(() => { if (!controller.signal.aborted) setBounds(null); })
      .finally(() => { if (!controller.signal.aborted) setMetadataLoaded(true); });
    return () => controller.abort();
  }, []);

  const mapAvailable = bounds != null && lng >= bounds[0] && lng <= bounds[2] && lat >= bounds[1] && lat <= bounds[3];

  useEffect(() => {
    if (!element.current || !mapAvailable) return;
    const map = new maplibregl.Map({ container: element.current, style: localMapStyle, center: [initialPosition.current.lng, initialPosition.current.lat], zoom: 15,
      // The frame draws the tile credit as the portal's folding "i", closed at the start like every other map.
      attributionControl: false });
    map.on("load", () => availableRef.current?.(true));
    map.on("error", () => availableRef.current?.(false));
    const marker = new maplibregl.Marker({ color: "#1558a6", draggable: true }).setLngLat([initialPosition.current.lng, initialPosition.current.lat]).addTo(map);
    marker.on("dragend", () => {
      const position = marker.getLngLat();
      onDragRef.current(position.lat, position.lng);
    });
    mapRef.current = map;
    markerRef.current = marker;
    setShownMap(map);
    return () => {
      setShownMap(null);
      availableRef.current?.(false);
      marker.remove();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, [mapAvailable]);

  useEffect(() => {
    const map = mapRef.current, marker = markerRef.current;
    if (!map || !marker) return;
    marker.setLngLat([lng, lat]);
    map.easeTo({ center: [lng, lat] });
  }, [lat, lng]);

  return <div style={{ position: "relative", width: "100%", height: "100%" }}>
    {mapAvailable ? <div ref={element} style={{ width: "100%", height: "100%" }} /> :
      <div role="status" style={{ padding: "var(--space-8)", textAlign: "center" }}>
        {metadataLoaded ? requireInteractive ? "Map tiles are unavailable at this address. Home pin placement is blocked until the map is available." : "Map tiles are unavailable at this address. You can still confirm the located pin." : "Checking map coverage..."}
        <br />Pin: {lat.toFixed(6)}, {lng.toFixed(6)}
      </div>}
    {mapAvailable && <><MapControls map={shownMap} size="compact" /><MapCredit /></>}
  </div>;
}
