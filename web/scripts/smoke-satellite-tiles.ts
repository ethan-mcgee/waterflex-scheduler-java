// The satellite relay against a stand-in for Google's Map Tiles API and the portal database: the monthly cap holds
// under parallel requests, tiles Google did not return are given back, a refused session is replaced once, Google's
// cache headers reach the browser, and the key and session token are never returned or logged.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { NextRequest } from "next/server";
import { createPrismaClient } from "../lib/portalDatabase";
import { relayTile, satelliteAttribution, satelliteMapSetting, tilesUsed } from "../lib/satelliteTiles";
import type { SatelliteSettings } from "../lib/satelliteTilesCore";
import { GET as tileRoute } from "../app/api/map/satellite/[z]/[x]/[y]/route";

const prisma = createPrismaClient();
const database = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).pathname.slice(1) : "";
if (database !== "waterflex_test") throw new Error("Requires waterflex_test");

const KEY = "smoke-secret-key", REFUSED_KEY = "smoke-refused-key";
const issued: string[] = [], revoked = new Set<string>();
let sessionsCreated = 0, tilesServed = 0;

function send(response: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
  response.writeHead(status, headers);
  response.end(body);
}

async function google(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "http://localhost");
  const key = url.searchParams.get("key");
  if (request.method === "POST" && url.pathname === "/v1/createSession") {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const parsed: unknown = JSON.parse(body);
    assert.deepEqual(parsed, { mapType: "satellite", language: "en-US", region: "US", scale: "scaleFactor2x", highDpi: true });
    if (key !== KEY) return send(response, 403, "{}");
    sessionsCreated += 1;
    const token = `smoke-session-${sessionsCreated}`;
    issued.push(token);
    return send(response, 200, JSON.stringify({ session: token, expiry: String(Math.floor(Date.now() / 1000) + 14 * 86400),
      tileWidth: 512, tileHeight: 512, imageFormat: "jpeg" }), { "Content-Type": "application/json" });
  }
  const session = url.searchParams.get("session") ?? "";
  if (key !== KEY || !issued.includes(session) || revoked.has(session)) return send(response, 403, "{}");
  if (url.pathname === "/tile/v1/viewport")
    return send(response, 200, JSON.stringify({ copyright: "Imagery ©2099 Smoke", maxZoomRects: [] }), { "Content-Type": "application/json" });
  const tile = /^\/v1\/2dtiles\/(\d+)\/(\d+)\/(\d+)$/.exec(url.pathname);
  if (tile === null) return send(response, 404, "");
  const z = Number(tile[1]);
  if (z === 21) return send(response, 404, "", { "Cache-Control": "public, max-age=3600" });
  if (z === 5) return send(response, 500, "");
  if (z === 6) await new Promise(resolve => setTimeout(resolve, 500));
  const headers = { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400", ETag: '"tile-etag"', "X-Goog-Internal": "not for browsers" };
  if (request.headers["if-none-match"] === '"tile-etag"') return send(response, 304, "", headers);
  tilesServed += 1;
  return send(response, 200, "JPEGDATA", headers);
}

const server = createServer((request, response) => { google(request, response).catch(() => send(response, 500, "")); });

async function main() {
  // Months far in the future, so the smoke never touches a real month's count.
  await prisma.$executeRaw`DELETE FROM "satellite_tile_usage" WHERE "month" LIKE '2099-%'`;
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing stub port");
  const tilesUrl = `http://127.0.0.1:${address.port}`;
  const logged: string[] = [];
  const keep = { warn: console.warn, log: console.log, error: console.error };
  for (const level of ["warn", "log", "error"] as const) console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  const responses: Response[] = [];
  const relay = async (settings: SatelliteSettings, tile: { z: number; x: number; y: number }, month: string, options: { ifNoneMatch?: string; signal?: AbortSignal } = {}) => {
    const response = await relayTile(prisma, settings, tile, { ...options, now: new Date(`${month}-15T12:00:00Z`) });
    responses.push(response.clone());
    return response;
  };
  try {
    // The cap holds under parallel requests: exactly the cap reaches Google, the rest are refused with 429.
    const capped: SatelliteSettings = { apiKey: KEY, monthlyCap: 5, tilesUrl };
    const parallel = await Promise.all(Array.from({ length: 12 }, (_, index) => relay(capped, { z: 10, x: index, y: 1 }, "2099-01")));
    assert.equal(parallel.filter(response => response.status === 200).length, 5);
    assert.equal(parallel.filter(response => response.status === 429).length, 7);
    assert.equal(await tilesUsed(prisma, "2099-01"), 5);
    assert.equal(tilesServed, 5);
    assert.equal(sessionsCreated, 1, "one session serves every tile");
    // A month at its cap gives the maps no imagery; a month under it gives them the session's tile size.
    assert.equal(await satelliteMapSetting(prisma, capped, new Date("2099-01-15T12:00:00Z")), null);
    assert.deepEqual(await satelliteMapSetting(prisma, capped, new Date("2099-02-15T12:00:00Z")), { tileSize: 512 });
    assert.equal(await satelliteMapSetting(prisma, null), null);

    const open: SatelliteSettings = { apiKey: KEY, monthlyCap: 1000, tilesUrl };
    // Google's image and cache headers reach the browser; its other headers do not.
    const ok = await relay(open, { z: 12, x: 1, y: 1 }, "2099-02");
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "JPEGDATA");
    assert.equal(ok.headers.get("cache-control"), "public, max-age=86400");
    assert.equal(ok.headers.get("etag"), '"tile-etag"');
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    assert.equal(ok.headers.get("x-goog-internal"), null);
    // A revalidation is relayed as a 304 and stays counted.
    const notModified = await relay(open, { z: 12, x: 1, y: 1 }, "2099-02", { ifNoneMatch: '"tile-etag"' });
    assert.equal(notModified.status, 304);
    assert.equal(await tilesUsed(prisma, "2099-02"), 2);
    // No imagery at a zoom is a 404 the map ignores, and Google's failure a 502; neither stays counted.
    const missing = await relay(open, { z: 21, x: 1, y: 1 }, "2099-02");
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("cache-control"), "public, max-age=3600");
    assert.equal((await relay(open, { z: 5, x: 1, y: 1 }, "2099-02")).status, 502);
    assert.equal(await tilesUsed(prisma, "2099-02"), 2);
    // A session Google refuses is replaced once, and the tile is asked for again on the new one.
    const before = sessionsCreated;
    for (const token of issued) revoked.add(token);
    assert.equal((await relay(open, { z: 12, x: 2, y: 1 }, "2099-02")).status, 200);
    assert.equal(sessionsCreated, before + 1);
    assert.equal(await tilesUsed(prisma, "2099-02"), 3);
    // A tile the map abandoned stays counted, since Google may already have served it.
    const abandon = new AbortController();
    setTimeout(() => abandon.abort(), 50);
    assert.equal((await relay(open, { z: 6, x: 1, y: 1 }, "2099-02", { signal: abandon.signal })).status, 499);
    assert.equal(await tilesUsed(prisma, "2099-02"), 4);
    // Google's credit for a viewport; the request is free and not counted.
    assert.equal(await satelliteAttribution(open, { zoom: 12, north: 41.3, south: 41.1, east: -95.9, west: -96.2 }), "Imagery ©2099 Smoke");
    assert.equal(await tilesUsed(prisma, "2099-02"), 4);

    // A key Google refuses: no tile, nothing counted, and no second session request within the minute.
    const refused: SatelliteSettings = { apiKey: REFUSED_KEY, monthlyCap: 1000, tilesUrl };
    const createdBefore = sessionsCreated;
    assert.equal((await relay(refused, { z: 12, x: 1, y: 1 }, "2099-03")).status, 502);
    assert.equal((await relay(refused, { z: 12, x: 1, y: 2 }, "2099-03")).status, 502);
    assert.equal(await tilesUsed(prisma, "2099-03"), 0);
    assert.equal(sessionsCreated, createdBefore);
    assert.equal(await satelliteMapSetting(prisma, refused, new Date("2099-03-15T12:00:00Z")), null);

    // The route refuses coordinates Google does not serve, and answers 503 while no key is set.
    const route = (z: string, x: string, y: string) => tileRoute(new NextRequest(`http://portal/api/map/satellite/${z}/${x}/${y}`), { params: Promise.resolve({ z, x, y }) });
    delete process.env.GOOGLE_MAPS_API_KEY;
    assert.equal((await route("3", "8", "0")).status, 400);
    assert.equal((await route("3", "1", "1")).status, 503);

    // Nothing the portal returned or logged carries the key or a session token.
    const secrets = [KEY, REFUSED_KEY, ...issued];
    for (const response of responses) {
      const text = `${[...response.headers].map(([name, value]) => `${name}:${value}`).join("\n")}\n${await response.text()}`;
      for (const secret of secrets) assert.ok(!text.includes(secret), "a response carries a secret");
    }
    for (const line of logged) for (const secret of secrets) assert.ok(!line.includes(secret), "a log line carries a secret");
  } finally {
    Object.assign(console, keep);
    await prisma.$executeRaw`DELETE FROM "satellite_tile_usage" WHERE "month" LIKE '2099-%'`;
    await prisma.$disconnect();
    server.close();
  }
  console.log("Satellite tile relay smoke passed");
}

main().catch(error => { console.error(error); process.exit(1); });
