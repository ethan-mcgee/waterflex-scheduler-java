import type { JobOffer } from "./useJobOffers";

/** "4:59", the time a held offer has left; "0:00" once it has run out. */
export function heldFor(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** "Wed, Dec 16", a service date as the schedule writes it. Read at noon UTC, so no time zone moves it to another day. */
export function dayText(dateKey: string): string {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

/** A service date in the three parts of a date tile: "Wed", "16" and "Dec". */
export function dayParts(dateKey: string): { weekday: string; day: string; month: string } {
  const part = (options: Intl.DateTimeFormatOptions) => new Date(`${dateKey}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", ...options });
  return { weekday: part({ weekday: "short" }), day: part({ day: "numeric" }), month: part({ month: "short" }) };
}

function time(value: string, timezone: string): string {
  return new Date(value).toLocaleTimeString(undefined, { timeZone: timezone, hour: "numeric", minute: "2-digit" });
}

/** "9:00 AM to 11:00 AM", the window the offer promises the customer, in the metro's time. */
export function offerWindow(offer: Pick<JobOffer, "windowStart" | "windowEnd">, timezone: string): string {
  return `${time(offer.windowStart, timezone)} to ${time(offer.windowEnd, timezone)}`;
}
