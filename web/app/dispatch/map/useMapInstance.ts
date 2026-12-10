"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { maplibregl } from "@/lib/maplibre";
import { localMapStyle } from "@/lib/localMapStyle";
import type { MapCamera } from "@/lib/mapCameraCore";

/**
 * One MapLibre map for the life of its container. The center, or the camera the user left the map at, is read once,
 * when the map is made; later views move the camera themselves, so a re-render never rebuilds the map or refetches its tiles.
 */
export function useMapInstance(container: RefObject<HTMLDivElement | null>, center: [number, number], camera: MapCamera | null = null): { map: maplibregl.Map | null; loaded: boolean } {
  const initialCenter = useRef(center);
  const initialCamera = useRef(camera);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const left = initialCamera.current;
    const created = new maplibregl.Map({ container: element, style: localMapStyle,
      center: left === null ? initialCenter.current : [left.lng, left.lat], zoom: left === null ? 10 : left.zoom,
      // The map's frame draws the tile credit itself, as MapCredit.
      attributionControl: false });
    created.addControl(new maplibregl.NavigationControl(), "top-right");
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
