"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { panelFoldKey, panelOpen, parsePanelFold, type FoldPanel, type FoldView, type PanelFold } from "@/lib/panelFoldCore";

const CHANGED = "waterflex:panel-fold";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/** The stored fold, or null when storage holds none or cannot be read (a locked-down browser). */
function readStored(key: string): PanelFold | null {
  try {
    return parsePanelFold(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

/**
 * Whether a schedule side panel is open, kept in the browser per panel and view, so leaving the view and coming back
 * finds the panel as it was left. The server renders the view's default; the stored choice applies once the page runs.
 */
export function usePanelFold(panel: FoldPanel, view: FoldView, openByDefault: boolean): [boolean, (open: boolean) => void] {
  const key = panelFoldKey(panel, view);
  const stored = useSyncExternalStore(subscribe, () => readStored(key), () => null);
  // Holds the choice for this visit when the browser refuses to store it.
  const [unsaved, setUnsaved] = useState<PanelFold | null>(null);
  const setOpen = useCallback((open: boolean) => {
    const fold: PanelFold = open ? "open" : "folded";
    try {
      window.localStorage.setItem(key, fold);
      setUnsaved(null);
      window.dispatchEvent(new Event(CHANGED));
    } catch {
      // Storage is full or blocked: the panel still follows the click for this visit.
      setUnsaved(fold);
    }
  }, [key]);
  return [panelOpen(unsaved ?? stored, openByDefault), setOpen];
}
