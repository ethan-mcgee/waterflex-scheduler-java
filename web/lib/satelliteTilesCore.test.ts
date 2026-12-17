import { test } from "node:test";
import assert from "node:assert/strict";
import { billingMonth, DEFAULT_MONTHLY_CAP, parseSession, parseTile, satelliteSettings, sessionUsable, viewportQuery, viewportResponse } from "./satelliteTilesCore";

test("satellite is off without a key, and on with the free allowance as its cap by default", () => {
  assert.equal(satelliteSettings({}), null);
  assert.equal(satelliteSettings({ GOOGLE_MAPS_API_KEY: "   " }), null);
  assert.deepEqual(satelliteSettings({ GOOGLE_MAPS_API_KEY: " k " }), { apiKey: "k", monthlyCap: DEFAULT_MONTHLY_CAP, tilesUrl: "https://tile.googleapis.com" });
  assert.deepEqual(satelliteSettings({ GOOGLE_MAPS_API_KEY: "k", GOOGLE_TILES_MONTHLY_CAP: "20", GOOGLE_TILES_URL: "http://127.0.0.1:9/" }),
    { apiKey: "k", monthlyCap: 20, tilesUrl: "http://127.0.0.1:9" });
  assert.equal(satelliteSettings({ GOOGLE_MAPS_API_KEY: "k", GOOGLE_TILES_MONTHLY_CAP: "0" })?.monthlyCap, 0);
});

test("a cap or tile URL that cannot be read is refused rather than defaulted", () => {
  for (const cap of ["-1", "1e5", "100,000", "ten", "1.5"])
    assert.throws(() => satelliteSettings({ GOOGLE_MAPS_API_KEY: "k", GOOGLE_TILES_MONTHLY_CAP: cap }), /whole number/);
  assert.throws(() => satelliteSettings({ GOOGLE_MAPS_API_KEY: "k", GOOGLE_TILES_URL: "not a url" }), /valid URL/);
  assert.throws(() => satelliteSettings({ GOOGLE_MAPS_API_KEY: "k", GOOGLE_TILES_URL: "ftp://tiles" }), /http or https/);
});

test("a session answer is read with its tile size and expiry, and a malformed one is refused", () => {
  const session = parseSession({ session: "tok", expiry: "1700000000", tileWidth: 512, tileHeight: 512, imageFormat: "jpeg" });
  assert.deepEqual(session, { token: "tok", expiresAt: 1_700_000_000_000, tileSize: 512 });
  assert.throws(() => parseSession({ session: "", expiry: "1", tileWidth: 256, tileHeight: 256, imageFormat: "png" }));
  assert.throws(() => parseSession({ session: "tok", expiry: 1, tileWidth: 256, tileHeight: 256, imageFormat: "png" }));
  assert.throws(() => parseSession({ session: "tok", expiry: "1", tileWidth: 256, tileHeight: 512, imageFormat: "png" }), /square/);
  assert.throws(() => parseSession({ session: "tok", expiry: "1", tileHeight: 256, imageFormat: "png" }));
  assert.throws(() => parseSession(null));
});

test("a session is replaced an hour before it expires", () => {
  const session = { token: "t", expiresAt: 10 * 3_600_000, tileSize: 256 };
  assert.equal(sessionUsable(session, 8 * 3_600_000), true);
  assert.equal(sessionUsable(session, 9 * 3_600_000), false);
});

test("only tiles Google serves are relayed", () => {
  assert.deepEqual(parseTile("0", "0", "0"), { z: 0, x: 0, y: 0 });
  assert.deepEqual(parseTile("3", "7", "7"), { z: 3, x: 7, y: 7 });
  assert.equal(parseTile("3", "8", "0"), null);
  assert.equal(parseTile("23", "0", "0"), null);
  assert.equal(parseTile("1", "-1", "0"), null);
  assert.equal(parseTile("1", "0x1", "0"), null);
  assert.equal(parseTile("", "0", "0"), null);
});

test("the attribution viewport and Google's credit are validated", () => {
  assert.equal(viewportQuery.safeParse({ zoom: "12", north: "41.3", south: "41.1", east: "-95.9", west: "-96.2" }).success, true);
  assert.equal(viewportQuery.safeParse({ zoom: "12", north: "41.1", south: "41.3", east: "-95.9", west: "-96.2" }).success, false);
  assert.equal(viewportQuery.safeParse({ zoom: "23", north: "41.3", south: "41.1", east: "-95.9", west: "-96.2" }).success, false);
  assert.equal(viewportQuery.safeParse({ zoom: "12", north: "91", south: "41.1", east: "-95.9", west: "-96.2" }).success, false);
  assert.equal(viewportQuery.safeParse({ zoom: "12", north: "41.3", south: "41.1", east: "-95.9" }).success, false);
  assert.deepEqual(viewportResponse.parse({ copyright: "Imagery ©2026 Google", maxZoomRects: [] }), { copyright: "Imagery ©2026 Google" });
  assert.equal(viewportResponse.safeParse({}).success, false);
});

test("the billing month turns over at midnight Pacific time", () => {
  assert.equal(billingMonth(new Date("2026-12-01T07:59:59Z")), "2026-11");
  assert.equal(billingMonth(new Date("2026-12-01T08:00:00Z")), "2026-12");
  assert.equal(billingMonth(new Date("2027-01-01T07:59:59Z")), "2026-12");
  assert.equal(billingMonth(new Date("2026-07-01T07:00:00Z")), "2026-07");
});
