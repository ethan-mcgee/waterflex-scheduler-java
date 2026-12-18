"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/app/portal/ui";

/** How the title row's button opens the form: the calendar on screen registers it, with whether it may open now. */
interface Opener { open: () => void; disabled: boolean }

const OpenerContext = createContext<{ opener: Opener | null; setOpener: (opener: Opener | null) => void } | null>(null);

/**
 * Joins the page's title row, which the server draws, to the calendar, which owns the new work order form. The
 * calendar registers how to open it; the button in the title row uses that, or links to the calendar when none is on
 * screen.
 */
export function NewWorkOrderProvider({ children }: { children: ReactNode }) {
  const [opener, setOpener] = useState<Opener | null>(null);
  const value = useMemo(() => ({ opener, setOpener }), [opener]);
  return <OpenerContext.Provider value={value}>{children}</OpenerContext.Provider>;
}

/** Makes the calendar the place the title row's button opens the form, for as long as it is on screen. */
export function useNewWorkOrderOpener(open: () => void, disabled: boolean) {
  const setOpener = useContext(OpenerContext)?.setOpener;
  const latest = useRef(open);
  useEffect(() => { latest.current = open; });
  useEffect(() => {
    if (setOpener === undefined) return;
    setOpener({ open: () => latest.current(), disabled });
    return () => setOpener(null);
  }, [setOpener, disabled]);
}

/**
 * "New Work Order" in the schedule's title row, beside the view switch. On the calendar it opens the form at once; on
 * the map, which has no calendar to place on, it opens the calendar with the form. It waits while a moved visit holds
 * a picked place, which has to be saved, put back or cancelled first.
 */
export function NewWorkOrderButton({ calendarHref }: { calendarHref: string }) {
  const opener = useContext(OpenerContext)?.opener ?? null;
  const label = <><Plus size={14} aria-hidden />New Work Order</>;
  if (opener === null) return <Button href={calendarHref}>{label}</Button>;
  return <Button onClick={opener.open} disabled={opener.disabled}
    title={opener.disabled ? "Save, put back or cancel the visit being moved first." : undefined}>{label}</Button>;
}
