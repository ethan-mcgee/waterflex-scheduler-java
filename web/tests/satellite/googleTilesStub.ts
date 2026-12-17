// A stand-in for Google's Map Tiles API for the satellite browser tests (playwright.satellite.config.ts): sessions,
// one-pixel image tiles and an imagery credit. The portal's server calls it as it would call Google.
import { createServer } from "node:http";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0) throw new Error("Give the stub's port");
/** A valid one-pixel PNG; MapLibre draws it stretched over the tile. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
export const STUB_COPYRIGHT = "Imagery ©2026 Browser Test";

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/health") { response.end("ok"); return; }
  if (request.method === "POST" && url.pathname === "/v1/createSession") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ session: "browser-session", expiry: String(Math.floor(Date.now() / 1000) + 14 * 86400),
      tileWidth: 512, tileHeight: 512, imageFormat: "png" }));
    return;
  }
  if (url.pathname === "/tile/v1/viewport") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ copyright: STUB_COPYRIGHT, maxZoomRects: [] }));
    return;
  }
  if (/^\/v1\/2dtiles\/\d+\/\d+\/\d+$/.test(url.pathname)) {
    response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=60" });
    response.end(PIXEL);
    return;
  }
  response.writeHead(404);
  response.end();
}).listen(port, "127.0.0.1");
