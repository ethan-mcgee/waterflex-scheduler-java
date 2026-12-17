"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { MapView } from "@/lib/mapView";

const MapViewContext = createContext<MapView | null>(null);

export function MapViewProvider({ value, children }: { value: MapView; children: ReactNode }) {
  return <MapViewContext.Provider value={value}>{children}</MapViewContext.Provider>;
}

export function useMapView(): MapView {
  const value = useContext(MapViewContext);
  if (value === null) throw new Error("useMapView needs a MapViewProvider; the portal shell provides one");
  return value;
}
