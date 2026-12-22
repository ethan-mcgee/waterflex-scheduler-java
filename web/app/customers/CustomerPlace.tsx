"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { customerPlaceKey, foldedAt, parseCustomerPlace, scrolledTo, type CustomerPlace } from "@/lib/customerPlaceCore";
import { CUSTOMERS_HREF, openAccountNumber } from "@/lib/customerSections";

/**
 * Brings someone back to the customer they were on. A customer's page keeps its address, how far down it is and what
 * is folded; from another section the rail's Customers icon leads there instead of to the search. Opening the search
 * forgets it. It is kept for this browser tab, so two tabs can each be on a customer of their own.
 */
interface CustomerPlaces {
  read(): CustomerPlace | null;
  /** Null forgets the place. */
  write(place: CustomerPlace | null): void;
  /** Says the Customers icon was pressed: the page at `href` opens as it was left, where any other link opens it afresh. */
  goBack(href: string): void;
  /** The place `href` is being opened at, or null when it is opened afresh. */
  returningTo(href: string): CustomerPlace | null;
  /** Ends the return: the page is there, or the person went elsewhere first. */
  arrived(): void;
}

function customerPlaces(clientId: string): CustomerPlaces {
  const key = customerPlaceKey(clientId);
  let returning: string | null = null;
  // A browser that refuses storage keeps no place, and the icon opens the search.
  const read = () => { try { return parseCustomerPlace(window.sessionStorage.getItem(key)); } catch { return null; } };
  return {
    read,
    write(place) {
      try { if (place === null) window.sessionStorage.removeItem(key); else window.sessionStorage.setItem(key, JSON.stringify(place)); } catch { /* As above. */ }
    },
    goBack(href) { returning = href; },
    returningTo(href) {
      const place = returning === href ? read() : null;
      return place?.href === href ? place : null;
    },
    arrived() { returning = null; },
  };
}

const PlacesContext = createContext<CustomerPlaces | null>(null);

/** Gives the pages in the frame the place that `useCustomerReturn` keeps. */
export function CustomerPlaceProvider({ places, children }: { places: CustomerPlaces; children: ReactNode }) {
  return <PlacesContext value={places}>{children}</PlacesContext>;
}

function usePlaces(): CustomerPlaces {
  const places = useContext(PlacesContext);
  if (places === null) throw new Error("A customer's place is kept outside the portal frame");
  return places;
}

/** The address a customer's page is open at, with its query, as the place keeps it. */
function useAddress(): string {
  const pathname = usePathname(), query = useSearchParams().toString();
  return query === "" ? pathname : `${pathname}?${query}`;
}

const never = () => () => undefined;

/** The active dealership's place, for the frame, and the customer's page its Customers icon leads back to, or null when it leads to the search. */
export function useCustomerReturn(clientId: string): { places: CustomerPlaces; href: string | null } {
  const places = useMemo(() => customerPlaces(clientId), [clientId]);
  const pathname = usePathname();
  // Read as the frame is drawn, which each page's opening does; the server knows no place, so it draws the search's link.
  const href = useSyncExternalStore(never, () => places.read()?.href ?? null, () => null);
  useEffect(() => {
    if (openAccountNumber(pathname) !== null) return;
    places.arrived();
    if (pathname === CUSTOMERS_HREF) places.write(null);
  }, [places, pathname]);
  return { places, href };
}

/** Keeps the open customer's page as the place to come back to, and puts it where it was when it is come back to. */
export function useKeepPlace(): void {
  const places = usePlaces(), href = useAddress();
  useLayoutEffect(() => {
    const back = places.returningTo(href);
    places.arrived();
    if (back !== null) window.scrollTo({ top: back.scrollY, behavior: "instant" });
    const keep = () => places.write(scrolledTo(places.read(), href, window.scrollY));
    keep();
    window.addEventListener("scroll", keep, { passive: true });
    return () => window.removeEventListener("scroll", keep);
  }, [places, href]);
}

/** Whether a part of a customer's page that folds is open. Coming back to the page finds it as it was left. */
export function useKeptOpen(part: string, byDefault: boolean): [boolean, (open: boolean) => void] {
  const places = usePlaces(), href = useAddress();
  const [open, setOpen] = useState(() => places.returningTo(href)?.open[part] ?? byDefault);
  useEffect(() => {
    const place = foldedAt(places.read(), href, part, open);
    if (place !== null) places.write(place);
  }, [places, href, part, open]);
  return [open, setOpen];
}
