import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { billingMonth, parseSession, SESSION_REQUEST, sessionUsable, viewportResponse, type SatelliteSession, type SatelliteSettings } from "./satelliteTilesCore";

/**
 * The portal's relay for Google's satellite tiles. The browser asks the portal; the portal counts the tile against the
 * month's cap in its own database, then asks Google with the server's key, and passes Google's answer and cache
 * headers back unchanged. It stores no imagery. The key and session token never leave this module: they are not
 * returned, logged or written anywhere.
 */

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

const SESSION_TIMEOUT_MS = 5_000;
const TILE_TIMEOUT_MS = 10_000;
/** After Google refuses a session, pages wait this long before the portal asks again, so an outage does not slow them. */
const SESSION_RETRY_MS = 60_000;

type SessionState = { id: string; session: SatelliteSession | null; failedAt: number | null; pending: Promise<SatelliteSession | null> | null };
// Kept on globalThis so the development server's reloads and the route bundles share one session.
declare global { var waterflexSatelliteSession: SessionState | undefined; }

function stateFor(settings: SatelliteSettings): SessionState {
  const id = `${settings.tilesUrl}|${settings.apiKey}`;
  const current = globalThis.waterflexSatelliteSession;
  if (current !== undefined && current.id === id) return current;
  const fresh: SessionState = { id, session: null, failedAt: null, pending: null };
  globalThis.waterflexSatelliteSession = fresh;
  return fresh;
}

async function createSession(settings: SatelliteSettings, fetchImpl: typeof fetch): Promise<SatelliteSession | null> {
  try {
    const response = await fetchImpl(`${settings.tilesUrl}/v1/createSession?key=${encodeURIComponent(settings.apiKey)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(SESSION_REQUEST),
      signal: AbortSignal.timeout(SESSION_TIMEOUT_MS), cache: "no-store",
    });
    if (!response.ok) { console.warn(`Satellite session refused by Google (${response.status})`); return null; }
    return parseSession(await response.json());
  } catch (cause) {
    console.warn(`Satellite session unavailable: ${cause instanceof z.ZodError ? "unexpected answer" : cause instanceof Error ? cause.name : "error"}`);
    return null;
  }
}

/**
 * The current session, made when there is none or it is about to expire. `replace` asks for a new one after Google
 * refused the old. Null when Google would not give one; the portal then waits a minute before asking again.
 */
export async function satelliteSession(settings: SatelliteSettings, { replace = false, fetchImpl = fetch, now = Date.now() }:
  { replace?: boolean; fetchImpl?: typeof fetch; now?: number } = {}): Promise<SatelliteSession | null> {
  const state = stateFor(settings);
  if (!replace && state.session !== null && sessionUsable(state.session, now)) return state.session;
  if (state.pending !== null) return state.pending;
  if (!replace && state.failedAt !== null && now - state.failedAt < SESSION_RETRY_MS) return null;
  const pending = createSession(settings, fetchImpl).then(session => {
    state.session = session;
    state.failedAt = session === null ? Date.now() : null;
    return session;
  }).finally(() => { state.pending = null; });
  state.pending = pending;
  return pending;
}

const usageRows = z.array(z.object({ tiles: z.int().nonnegative() }));

/**
 * Counts one tile against the month, unless the month has reached the cap. One statement, so parallel requests cannot
 * pass the cap between a read and a write.
 */
export async function reserveTile(db: Db, month: string, cap: number): Promise<boolean> {
  if (cap <= 0) return false;
  const rows = usageRows.parse(await db.$queryRaw`
    INSERT INTO "satellite_tile_usage" ("month", "tiles") VALUES (${month}, 1)
    ON CONFLICT ("month") DO UPDATE SET "tiles" = "satellite_tile_usage"."tiles" + 1
    WHERE "satellite_tile_usage"."tiles" < ${cap}
    RETURNING "tiles"`);
  return rows.length === 1;
}

/** Gives back a tile counted for a request Google answered without a tile. */
export async function refundTile(db: Db, month: string): Promise<void> {
  await db.$executeRaw`UPDATE "satellite_tile_usage" SET "tiles" = "tiles" - 1 WHERE "month" = ${month} AND "tiles" > 0`;
}

/** Tiles relayed in the month; a month with no row has relayed none. */
export async function tilesUsed(db: Db, month: string): Promise<number> {
  const rows = usageRows.parse(await db.$queryRaw`SELECT "tiles" FROM "satellite_tile_usage" WHERE "month" = ${month}`);
  return rows[0]?.tiles ?? 0;
}

/** What the maps need to draw satellite imagery, or null when they should draw streets: no key, cap reached, or Google down. */
export async function satelliteMapSetting(db: Db, settings: SatelliteSettings | null, now = new Date()): Promise<{ tileSize: number } | null> {
  if (settings === null) return null;
  if (await tilesUsed(db, billingMonth(now)) >= settings.monthlyCap) return null;
  const session = await satelliteSession(settings);
  return session === null ? null : { tileSize: session.tileSize };
}

/** Google's answers that may mean the session was refused; the request is tried once more on a new session. */
const SESSION_REFUSED = new Set([400, 401, 403]);
/** Google's headers the browser needs to cache a tile as Google allows, and nothing else. */
const RELAYED_HEADERS = ["content-type", "cache-control", "etag", "last-modified", "expires"];

function problem(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function relayed(upstream: Response, body: BodyInit | null): Response {
  const headers = new Headers();
  for (const name of RELAYED_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(body, { status: upstream.status, headers });
}

/**
 * One tile for the browser. It is counted before Google is asked and given back when Google returns no tile. A 304
 * stays counted, since Google does not say whether it bills one; so does a request the browser abandoned, which Google
 * may already have served. The cap reached is 429, which the maps take as the signal to show streets.
 */
export async function relayTile(db: Db, settings: SatelliteSettings, tile: { z: number; x: number; y: number },
  { ifNoneMatch = null, signal, fetchImpl = fetch, now = new Date() }:
  { ifNoneMatch?: string | null; signal?: AbortSignal; fetchImpl?: typeof fetch; now?: Date } = {}): Promise<Response> {
  const month = billingMonth(now);
  if (!await reserveTile(db, month, settings.monthlyCap)) return problem(429, "This month's satellite imagery allowance is used up.");
  const fetchTile = (session: SatelliteSession) => fetchImpl(
    `${settings.tilesUrl}/v1/2dtiles/${tile.z}/${tile.x}/${tile.y}?session=${encodeURIComponent(session.token)}&key=${encodeURIComponent(settings.apiKey)}`,
    { headers: ifNoneMatch === null ? {} : { "If-None-Match": ifNoneMatch }, cache: "no-store",
      signal: signal === undefined ? AbortSignal.timeout(TILE_TIMEOUT_MS) : AbortSignal.any([signal, AbortSignal.timeout(TILE_TIMEOUT_MS)]) });
  try {
    let session = await satelliteSession(settings, { fetchImpl });
    if (session === null) { await refundTile(db, month); return problem(502, "Satellite imagery is unavailable."); }
    let upstream = await fetchTile(session);
    if (SESSION_REFUSED.has(upstream.status)) {
      await upstream.body?.cancel();
      const renewed = await satelliteSession(settings, { replace: true, fetchImpl });
      if (renewed !== null && renewed.token !== session.token) { session = renewed; upstream = await fetchTile(session); }
    }
    if (upstream.status === 200) return relayed(upstream, upstream.body);
    if (upstream.status === 304) return relayed(upstream, null);
    await upstream.body?.cancel();
    await refundTile(db, month);
    // No imagery at this zoom: MapLibre keeps the parent tile for a 404 rather than reporting an error.
    if (upstream.status === 404) return relayed(upstream, null);
    console.warn(`Satellite tile refused by Google (${upstream.status})`);
    return problem(502, "Satellite imagery is unavailable.");
  } catch (cause) {
    if (signal?.aborted === true) return problem(499, "The map no longer needs this tile.");
    await refundTile(db, month);
    console.warn(`Satellite tile unavailable: ${cause instanceof Error ? cause.name : "error"}`);
    return problem(502, "Satellite imagery is unavailable.");
  }
}

/** Google's imagery credit for a viewport, or null when Google would not say. The request is free and not counted. */
export async function satelliteAttribution(settings: SatelliteSettings,
  viewport: { zoom: number; north: number; south: number; east: number; west: number }, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const ask = (session: SatelliteSession) => {
    const query = new URLSearchParams({ session: session.token, key: settings.apiKey, zoom: String(viewport.zoom),
      north: String(viewport.north), south: String(viewport.south), east: String(viewport.east), west: String(viewport.west) });
    return fetchImpl(`${settings.tilesUrl}/tile/v1/viewport?${query}`, { cache: "no-store", signal: AbortSignal.timeout(SESSION_TIMEOUT_MS) });
  };
  try {
    const session = await satelliteSession(settings, { fetchImpl });
    if (session === null) return null;
    let response = await ask(session);
    if (SESSION_REFUSED.has(response.status)) {
      await response.body?.cancel();
      const renewed = await satelliteSession(settings, { replace: true, fetchImpl });
      if (renewed === null || renewed.token === session.token) return null;
      response = await ask(renewed);
    }
    if (!response.ok) { await response.body?.cancel(); return null; }
    return viewportResponse.parse(await response.json()).copyright;
  } catch {
    return null;
  }
}
