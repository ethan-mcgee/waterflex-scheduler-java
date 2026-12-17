import { z } from "zod";

/**
 * Google's satellite imagery for the portal's maps (Map Tiles API, 2D tiles), without I/O: its settings, the shapes of
 * Google's answers, tile coordinates and the billing month. The portal relays every tile (satelliteTiles.ts), so the
 * key stays on the server and each billable tile is counted against the monthly cap before Google is asked.
 */

/** The environment variables read here; process.env in the portal, a plain object in tests. */
type Env = Readonly<Record<string, string | undefined>>;

/** Google's free monthly allowance for 2D map tiles, the cap the owner chose. */
export const DEFAULT_MONTHLY_CAP = 100_000;
const DEFAULT_TILES_URL = "https://tile.googleapis.com";
/** The deepest zoom Google serves 2D tiles at. */
export const MAX_TILE_ZOOM = 22;

export interface SatelliteSettings {
  apiKey: string;
  /** Tiles per billing month; the portal asks Google for no more. */
  monthlyCap: number;
  /** Google's tile service, without a trailing slash; only tests point it elsewhere. */
  tilesUrl: string;
}

/**
 * The satellite settings, or null when no key is set: the maps then draw the portal's own streets, as before. A cap or
 * URL that cannot be read is an error, never a silent default, since a wrong cap could spend money.
 */
export function satelliteSettings(env: Env = process.env): SatelliteSettings | null {
  const apiKey = env.GOOGLE_MAPS_API_KEY?.trim() ?? "";
  if (apiKey === "") return null;
  const capText = env.GOOGLE_TILES_MONTHLY_CAP?.trim() ?? "";
  let monthlyCap = DEFAULT_MONTHLY_CAP;
  if (capText !== "") {
    if (!/^\d{1,9}$/.test(capText)) throw new Error("GOOGLE_TILES_MONTHLY_CAP must be a whole number of tiles");
    monthlyCap = Number(capText);
  }
  const urlText = env.GOOGLE_TILES_URL?.trim() ?? "";
  let tilesUrl = DEFAULT_TILES_URL;
  if (urlText !== "") {
    let parsed: URL;
    try { parsed = new URL(urlText); } catch { throw new Error("GOOGLE_TILES_URL is not a valid URL"); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("GOOGLE_TILES_URL needs an http or https URL");
    tilesUrl = urlText.replace(/\/+$/, "");
  }
  return { apiKey, monthlyCap, tilesUrl };
}

/** The session request: satellite imagery alone, no labels, at twice the pixels so a quarter of the tiles fill a view. */
export const SESSION_REQUEST = { mapType: "satellite", language: "en-US", region: "US", scale: "scaleFactor2x", highDpi: true } as const;

/** Google's createSession answer. Tiles are square and drawn at their own pixel size. */
export const sessionResponse = z.object({
  session: z.string().trim().min(1),
  /** Seconds since the epoch, as a string. */
  expiry: z.string().regex(/^\d{1,12}$/),
  tileWidth: z.int().min(128).max(1024),
  tileHeight: z.int().min(128).max(1024),
  imageFormat: z.string().trim().min(1),
}).refine(value => value.tileWidth === value.tileHeight, "Satellite tiles must be square");

export interface SatelliteSession {
  token: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  tileSize: number;
}

export function parseSession(raw: unknown): SatelliteSession {
  const parsed = sessionResponse.parse(raw);
  return { token: parsed.session, expiresAt: Number(parsed.expiry) * 1000, tileSize: parsed.tileWidth };
}

/** A session is replaced an hour before Google retires it (they last two weeks), so no tile is asked for on a stale one. */
const SESSION_MARGIN_MS = 60 * 60 * 1000;

export function sessionUsable(session: SatelliteSession, now: number): boolean {
  return session.expiresAt - SESSION_MARGIN_MS > now;
}

/** Google's viewport answer: the imagery credit that must be shown for the area in view. */
export const viewportResponse = z.object({ copyright: z.string() });

/** A tile's coordinates from its URL, or null when they name no tile Google serves. */
export function parseTile(z: string, x: string, y: string): { z: number; x: number; y: number } | null {
  if (![z, x, y].every(part => /^\d{1,7}$/.test(part))) return null;
  const zoom = Number(z), column = Number(x), row = Number(y);
  if (zoom > MAX_TILE_ZOOM) return null;
  const count = 2 ** zoom;
  return column < count && row < count ? { z: zoom, x: column, y: row } : null;
}

const latitude = z.coerce.number().finite().min(-90).max(90);
const longitude = z.coerce.number().finite().min(-180).max(180);
/** A viewport the attribution route asks Google about. West may exceed east across the antimeridian. */
export const viewportQuery = z.object({
  zoom: z.coerce.number().int().min(0).max(MAX_TILE_ZOOM),
  north: latitude, south: latitude, east: longitude, west: longitude,
}).refine(value => value.north > value.south, "North must be above south");

const MONTH = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" });

/** The billing month, "YYYY-MM" in Pacific time, where Google's usage periods turn over. */
export function billingMonth(at: Date): string {
  const parts = MONTH.formatToParts(at);
  const year = parts.find(part => part.type === "year")?.value, month = parts.find(part => part.type === "month")?.value;
  if (year === undefined || month === undefined) throw new Error("Could not read the billing month");
  return `${year}-${month}`;
}

/** The portal's relay path for a tile, which the maps' raster source fills in. */
export const SATELLITE_TILE_PATH = "/api/map/satellite/{z}/{x}/{y}";
