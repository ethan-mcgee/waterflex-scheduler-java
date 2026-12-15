import tzLookup from "@photostructure/tz-lookup";

/**
 * Time zones come from where a dealership is, never from a setting someone types. A metro's zone is the zone of its
 * depots' pins, and a client's zone is its main dealership's (lib/clientTimeZone.ts). Coordinates decide, not the state
 * or ZIP: Nebraska, Idaho, Texas, Florida and other states span two zones.
 */

/** Whether the runtime knows `zone` as an IANA time zone, such as America/Los_Angeles. */
export function isTimeZone(zone: string): boolean {
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(zone)) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; }
}

/** The IANA time zone at a point, from an offline boundary table. Throws for coordinates that are not a place on Earth. */
export function timeZoneAt(lat: number, lng: number): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    throw new Error(`There is no time zone at ${lat}, ${lng}`);
  const zone = tzLookup(lat, lng);
  // The table answers "Etc/GMT+8" style zones at sea; a dealership is on land, so anything else is a bad pin.
  if (zone.startsWith("Etc/") || !isTimeZone(zone)) throw new Error(`The pin at ${lat}, ${lng} is not on land in a known time zone`);
  return zone;
}

/** A zone's name as people say it on a date, such as "Pacific Time" (the date decides nothing, but Intl needs one). */
export function timeZoneName(zone: string, at = new Date()): string {
  if (!isTimeZone(zone)) throw new Error(`Unknown time zone ${zone}`);
  const generic = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(at)
    .find(part => part.type === "timeZoneName")?.value;
  return generic ?? zone;
}
