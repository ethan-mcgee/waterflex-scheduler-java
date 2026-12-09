"use client";

import { useState } from "react";
import { MAP_CREDIT } from "@/lib/localMapStyle";
import styles from "@/app/dispatch/dispatch.module.css";

/**
 * The map tiles' credit as a small "i" in the map's lower right, which opens the credit to its left. A click on the open
 * credit, or on the "i" again, closes it. Every map starts with it closed.
 */
export default function MapCredit() {
  const [open, setOpen] = useState(false);
  return <div className={styles.creditShadow}>
    <div className={styles.credit} data-open={open ? "" : undefined}>
      <button type="button" className={styles.creditButton} aria-label="Map credits" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="6.5" r="1.9" fill="currentColor" /><path d="M12 11v8" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>
      </button>
      <p className={styles.creditText} inert={!open} onClick={() => setOpen(false)}>{MAP_CREDIT}</p>
    </div>
  </div>;
}
