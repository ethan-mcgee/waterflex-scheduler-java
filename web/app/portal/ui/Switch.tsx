"use client";

import { useRef, useState, type PointerEvent } from "react";
import styles from "./ui.module.css";

/** How far the knob goes from off to on, as .switch in ui.module.css draws it, and how far a press may stray and still be one. */
const TRAVEL = 16, STRAY = 4;

/** On or off, as a pill whose knob slides: a press flips it, and so does sliding the knob past the middle. */
export function Switch({ label, checked, onChange, describedBy, disabled = false }: { label: string; checked: boolean; onChange: (checked: boolean) => void; describedBy?: string; disabled?: boolean }) {
  const held = useRef<{ x: number; slid: boolean } | null>(null), afterSlide = useRef(false);
  const [knob, setKnob] = useState<number | null>(null);
  const placeOf = (event: PointerEvent, from: number) => Math.min(TRAVEL, Math.max(0, (checked ? TRAVEL : 0) + event.clientX - from));

  function press(event: PointerEvent<HTMLButtonElement>) {
    afterSlide.current = false;
    if (disabled || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    held.current = { x: event.clientX, slid: false };
  }
  function slide(event: PointerEvent) {
    const from = held.current;
    if (from === null || (!from.slid && Math.abs(event.clientX - from.x) < STRAY)) return;
    from.slid = true;
    setKnob(placeOf(event, from.x));
  }
  function release(event: PointerEvent) {
    const from = held.current;
    held.current = null;
    setKnob(null);
    if (from === null || !from.slid) return;
    // The click that follows a slide is part of it, not a press of its own.
    afterSlide.current = true;
    const on = placeOf(event, from.x) > TRAVEL / 2;
    if (on !== checked) onChange(on);
  }
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} aria-describedby={describedBy} disabled={disabled} className={styles.switch} data-sliding={knob !== null || undefined}
      onPointerDown={press} onPointerMove={slide} onPointerUp={release} onPointerCancel={() => { held.current = null; setKnob(null); }}
      onClick={event => { if (afterSlide.current && event.detail !== 0) { afterSlide.current = false; return; } onChange(!checked); }}>
      <span style={knob === null ? undefined : { transform: `translateX(${knob}px)` }} />
    </button>
  );
}
