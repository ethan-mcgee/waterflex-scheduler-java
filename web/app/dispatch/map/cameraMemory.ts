"use client";

import { parseMapCamera, storedMapCamera, type MapCamera } from "@/lib/mapCameraCore";

/** The camera kept under `key` for this tab, or null when none is kept or the browser will not read storage. */
export function readMapCamera(key: string): MapCamera | null {
  try {
    return parseMapCamera(window.sessionStorage.getItem(key));
  } catch {
    return null;
  }
}

/** Keeps the camera for this tab; a browser that refuses storage simply opens fitted to the day next time. */
export function writeMapCamera(key: string, camera: MapCamera): void {
  try {
    window.sessionStorage.setItem(key, storedMapCamera(camera));
  } catch {
    // Storage is full or blocked: the map still works, it is just not remembered.
  }
}
