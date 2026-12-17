/**
 * Each metro's own address lookup (Nominatim) and map tiles. A portal serving one region needs no setting: every metro
 * uses NOMINATIM_URL and the tile set at http://localhost:8083/omaha, as before. A portal serving several regions lists
 * each metro's services in NOMINATIM_METRO_URLS and TILES_METRO_URLS ("metro-a=url,metro-b=url", the format of the
 * scheduler's ROUTING_METRO_URLS), and then a metro it does not list has no lookup or map: it never borrows another
 * region's, whose addresses and roads are not its own.
 */

/** The environment variables read here; process.env in the portal, a plain object in tests. */
type Env = Readonly<Record<string, string | undefined>>;

const SINGLE_REGION_NOMINATIM = "http://localhost:8082";
const SINGLE_REGION_TILES = "http://localhost:8083/omaha";

/** Parses "metro-a=url,metro-b=url"; a malformed entry or a repeated metro is an error, never skipped. */
export function parseMetroUrls(value: string, variable: string): Map<string, string> {
  const urls = new Map<string, string>();
  for (const entry of value.split(",").map(item => item.trim()).filter(item => item !== "")) {
    const split = entry.indexOf("=");
    const metroId = split < 0 ? "" : entry.slice(0, split).trim(), url = split < 0 ? "" : entry.slice(split + 1).trim();
    if (metroId === "" || url === "") throw new Error(`${variable} has an entry that is not metro=url: ${entry}`);
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error(`${variable} has an invalid URL for ${metroId}`); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`${variable} needs an http or https URL for ${metroId}`);
    if (urls.has(metroId)) throw new Error(`${variable} lists ${metroId} twice`);
    urls.set(metroId, url.replace(/\/+$/, ""));
  }
  return urls;
}

function lookup(variable: string, fallback: string, metroId: string, env: Env): string | null {
  const listed = env[variable];
  if (listed === undefined || listed.trim() === "") return fallback;
  return parseMetroUrls(listed, variable).get(metroId) ?? null;
}

/** The metro's Nominatim base URL, or null when this portal serves several regions and does not list the metro. */
export function nominatimUrlFor(metroId: string, env: Env = process.env): string | null {
  return lookup("NOMINATIM_METRO_URLS", env.NOMINATIM_URL ?? SINGLE_REGION_NOMINATIM, metroId, env);
}

/**
 * The metro's tile set as the browser reaches it, without a trailing slash: tiles are `<url>/{z}/{x}/{y}.mvt` and its
 * metadata `<url>.json`. Null when this portal serves several regions and does not list the metro.
 */
export function tilesUrlFor(metroId: string, env: Env = process.env): string | null {
  return lookup("TILES_METRO_URLS", SINGLE_REGION_TILES, metroId, env);
}
