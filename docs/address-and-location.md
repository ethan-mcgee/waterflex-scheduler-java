# Address matching and booking location

Booking, technician creation, depot creation and depot location edits share one geocoder client, `web/lib/geocode.ts`, backed by the active Nominatim. This page describes how addresses are matched, how booking confirms a location before it searches for appointments, and how map coverage is prepared. The map commands themselves are in the README.

## Address matching

`web/lib/streetNormalization.ts` holds all 206 primary street suffix names and their standard abbreviations from [USPS Publication 28, Appendix C1](https://pe.usps.com/text/pub28/28apc_002.htm) (retrieved 2026-09-24). The table's middle column of additional common variants is deliberately excluded.

Street comparison ignores case, repeated or surrounding whitespace and abbreviation periods. A suffix is recognized only at the end, or before a trailing direction, with a street-name token before it. All eight compass directions normalize at street-name boundaries while keeping a nonempty name. Internal words stay literal: `St Charles Rd` does not become `Saint Charles Road`, and `Circle Dr` does not match `Cir Dr`. Directions are never discarded. Street rules do not apply to city, state, country, ZIP or house-number comparisons, and the submitted spelling is what gets stored.

So `2825 S 170th Plz`, `2825 S 170th Plaza` and `2825 South 170th Plaza` in Omaha, NE 68130 match the same house, while ZIP 68103 conflicts with the returned 68130 and is rejected without a correction suggestion.

Nominatim's [address categories depend on OSM tagging](https://nominatim.org/release-docs/latest/api/Output/), so absent locality fields are treated as incomplete evidence, not as a mismatch. City, town, village, hamlet, suburb and municipality can each match the entered locality. Known street, direction, house, state, country and ZIP conflicts are rejected. Incomplete evidence is approximate and needs manual pin confirmation. Malformed coordinates, structures and inverted bounds are errors.

Technician and depot forms show timeout, unavailable-service and malformed-response messages separately from save errors. Address edits clear candidates, confirmations and stale lookup errors; request versions stop an old response from replacing newer input, and failures keep the draft.

## Booking location review

Booking confirms the location before searching appointments. Lookup creates no customer, address, job, offer or reservation. The customer can correct an exact match, place a pin after no match, retry lookup or maps, edit the address, or ask for follow-up. Map load and tile failures block pin confirmation.

Lookup is bounded by the current depot-circle envelope and runs three stages (full address; without state; street plus ZIP without city and state) with deduplication and one eight-second deadline (`AbortSignal.timeout(8000)` in `web/lib/geocode.ts`). An exact result ends lookup; approximate segments accumulate across stages.

### Contracts

- `POST /api/book/location`: takes a complete address and returns a typed `MATCHED`, `NEEDS_PLACEMENT` or `NO_MATCH` with candidates, bounds and the validated service-area circles. Lookup failures return retryable HTTP errors, never an empty success.
- `POST /api/book`: `confirmedPin: { lat, lng, manuallyConfirmed: true }` allows a manual location without geocoding; other callers still need an exact matching house. A missing location returns `LOCATION_REQUIRED` with no writes. `followUp: true` creates an address follow-up request with null location and provenance.
- `MANUALLY_CONFIRMED` provenance and nullable `address.pinConfirmedAt` keep the entered address text; manual confirmation never fabricates a geocoder timestamp.
- Nullable `job.bookingRequestFingerprint` is a SHA-256 of the normalized request fields, contact details, service, pin and intent. A retry with the same request ID reuses the job; changed details, or a legacy request with no fingerprint, return 409.

Migration `20260929180000_booking_location_confirmation` added the two nullable columns.

## Map coverage

Coverage is the union of each metro's depot circles (`serviceRadiusMi`); maps are prepared for that envelope plus `marginMi`. The import merges the Nebraska, Iowa and [Missouri](https://download.geofabrik.de/north-america/us/missouri.html) extracts and TIGER address data. Its manifest records source timestamps, SHA-256 checksums, the prepared circles and bounds, the merged PBF, tile and graph checksums and tool versions. Each new source snapshot gets a new immutable version.

Validation checks current depot coverage, preview service readiness, routing identity and version, tile bounds, and real geocoder, road and tile responses for points spread across the covered states. It writes a manifest-bound `validated.json` only on success, and activation refuses a version without one. Revalidate when depot coordinates, radii, data or service versions change. The first prepared version's manifest and validation report are kept locally in `research/validation/` (not committed).

Prepare, validate and activate with `infra/prepare-map.ps1`, `infra/validate-map.ps1` and `infra/activate-map.ps1` (see the README). For rollback, restore the `.env.before-<version>` backup that activation printed and restart `nominatim`, `routing-service` and `tiles`. Never use `docker compose down -v` or delete the application or previous Nominatim volumes.

### More than one region

The active map serves one region. Another region, such as Hurst Water's Central Coast (`metro-paso-robles`), is a map version of its own served beside it by its own routing, Nominatim and tiles services (`docker-compose.metro-paso-robles.yml`); activation swaps only the active map and keeps such overlays listed. Prepare and validate that version for its own metro's depots with `-Metro <metro-id>`, so its coverage never has to reach another region's depots, and never activate it.

The portal then looks addresses up, and draws maps, with each metro's own services, listed in `NOMINATIM_METRO_URLS` and `TILES_METRO_URLS` (`metro=url` pairs, as the scheduler's `ROUTING_METRO_URLS`). A client's searches and maps use its main branch's metro. Once those lists are set, a metro they do not name has no lookup or map: it never borrows another region's. Without them every metro uses `NOMINATIM_URL` and the active tile set, as a one-region portal always has.

## Satellite imagery

Every portal map can draw Google's satellite imagery in place of the local streets: the Optimize board, the schedule's Map and Dual views, the new and edit work order windows, technician homes, branch depots and the dispatch testing page. It is satellite imagery alone, with no Google labels; routes, stops, homes, depots and pins draw on top as they do on the streets. Without a key every map draws the local streets, exactly as before.

The imagery comes from Google's Map Tiles API (2D tiles, `mapType: "satellite"`), drawn by the same MapLibre maps as a raster layer. The browser never calls Google. It asks the portal for each tile, and the portal counts the tile, then fetches it with the server's key and passes Google's image and cache headers back unchanged. The portal stores no imagery.

This diagram shows the path of one satellite tile.

```text
browser --/api/map/satellite/z/x/y--> web --count 1 against the cap--> db (satellite_tile_usage)
        <--image, Google's headers--- web --/v1/2dtiles/z/x/y----------> tile.googleapis.com
```

### Cost and the monthly cap

Google bills each 2D tile it returns. The first 100,000 tiles a month are free, then $0.60 per 1,000 (Google's price list, read 2026-12-17). Session and credit (viewport) requests are free and are not counted.

The portal enforces a monthly cap itself, since Google offers only daily and per-minute quotas. `GOOGLE_TILES_MONTHLY_CAP` defaults to 100,000, the free allowance, so the imagery costs nothing. Each tile is counted in the portal database before Google is asked, in one statement, so parallel requests cannot pass the cap. A tile Google did not return (no imagery at that zoom, or an error) is given back. A revalidation (304) and a tile the map abandoned stay counted, since Google may have billed them. The month turns over at midnight Pacific time.

These choices keep the tile count low:

- Tiles are 512 pixels at twice the density, so a view needs a quarter of the tiles that 256-pixel tiles would.
- Tile addresses on the portal never change, so the browser serves a view it has seen from its own cache for as long as Google's headers allow.
- Hidden street layers load nothing, and a branch or home pin jumps to a new address instead of gliding across the map.
- Imagery is asked for only inside the metro's coverage (see the next section).

`GET /api/map/satellite/usage` answers the month, the tiles used and the cap.

### Where a map can go

Every map, on imagery or streets, stays within its metro's coverage: the box around the depots' service circles plus the 10 mile margin the street tiles are prepared with, the same box `infra/prepare-map.ps1` uses (`web/lib/mapLimitsCore.ts`). The portal works it out from the depots and `serviceRadiusMi`, so it follows new branches. Within it:

- **Dragging:** the map cannot be moved outside the box.
- **Zooming out:** stops where the box fills the map; the zoom-out button is then marked unavailable. The limit follows the map's size.
- **Imagery:** the satellite source asks Google for no tile outside the box.

The box widens to take in what a map must show past it: the technicians' homes and visits a route map opens on, the day's routes when the map fits to them, a depot or home pin, or an address the new work order window finds. A metro with no depot yet has no box, so its maps are not limited and draw no imagery.

### When imagery is unavailable

The street map stays in every map's style, hidden, and is shown when imagery cannot be had:

- **The cap is reached:** the relay answers 429, every map shows the streets at once, and pages opened later this month start on the streets.
- **Google fails or is slow:** after three failed tiles the map shows the streets. A session Google refuses is replaced once before a tile is given up.
- **No key:** the relay answers 503 and the maps draw the streets from the start.

After a fallback the route maps say "Satellite imagery is unavailable; the street map is shown." The street map's own "i" credit returns, and maps opened later in that tab start on the streets until it is reloaded. Imagery never decides whether a pin can be confirmed: that still depends on the street tiles' coverage, so a Google outage or a used-up month never blocks booking or a home pin.

### Credit

While imagery shows, the map shows the Google Maps logo and a "Data Sources" button, drawn on the imagery with no box behind them: in the upper right of the route maps (the schedule's Map and Dual views, the Optimize board and the dispatch testing page) and in the lower left of the small maps. The zoom buttons then take the lower right corner, which on a street map they share with its "i". The button opens the imagery credit Google gives for the area in view, which is fetched when the map stops moving. Where Google names no source, as it often does zoomed out, the logo stands alone.

Google's rules set what this can become ([Map Tiles API policies](https://developers.google.com/maps/documentation/tile/policies) and section 3.2.2(b) of the [Maps Platform terms](https://cloud.google.com/maps-platform/terms), read 2026-12-22):

- **Always shown:** the terms forbid modifying, obscuring or deleting the credit, so it cannot be hidden after a first view or removed while imagery shows.
- **Place:** Google says the credit usually goes in the lower right, and does not require it.
- **Logo:** the outlined asset from Google's attribution kit, unaltered, at `web/public/google/google-maps-logo-outlined.svg`. Google asks for the outlined logo on imagery, 16 to 19 px high, with 10 px clear to its left, right and top and 5 px below. The portal draws it at 16 px, so it cannot be made smaller.
- **Credit text:** Google asks for it in full and offers a clickable "Data sources" label where the map is too small for that. The portal uses the label at every size and zoom (owner's decision, 2026-12-22), which goes further than that wording on the wide maps.

### Setup

1. In Google Cloud, create a project for the portal alone, attach billing (Google requires it even for free use) and enable the Map Tiles API.
2. Create an API key restricted to the Map Tiles API. It needs no website restriction, because only the portal's server uses it.
3. Put the key in the root `.env` (ignored by git) as `GOOGLE_MAPS_API_KEY=<key>`, then `docker compose up -d web`.
4. Optionally, set a $1 budget alert on the billing account as a second line of defence.

The settings the `web` service reads:

- **`GOOGLE_MAPS_API_KEY`:** turns satellite imagery on. Never commit it.
- **`GOOGLE_TILES_MONTHLY_CAP`:** tiles per month; default 100000. A value that is not a whole number stops the portal rather than defaulting.
- **`GOOGLE_TILES_URL`:** Google's tile service; only the tests change it.

## Tests

- `npm run test:geocode`: all 206 suffix pairs, common pairs, the eight directions, strict conflicts, null and invalid responses, the approximate fallback and distinct API outcomes.
- `npm run test:address-matching:integration`: a deterministic Nominatim fixture through the real API handlers against `waterflex_test`; checks preview and save agreement, stored spelling, strict ZIP, booking follow-up and failed-write guards. It needs `DATABASE_URL` pointing at `waterflex_test` and `ENGINE_URL` matching `SCHEDULER_TEST_URL` (default `http://127.0.0.1:18000`).
- `web/scripts/smoke-booking-location.ts` and `smoke-booking-geography.ts`: read-only lookup, manual search, booking, release, concurrent retry, changed-ID conflicts, provenance and typed failures, the second against a prepared road graph.
- Browser regressions cover no-match placement, exact-match correction, explicit confirmation, stale requests, tile outage, follow-up and search failures.
- `npm run test:satellite-tiles:integration`: the satellite relay against a stand-in for Google and `waterflex_test`; checks the cap under parallel requests, refunds, session renewal, relayed cache headers and that the key and session never reach a response or a log.
- `npm run test:ui:satellite`: the maps with a key against a stand-in Google (`web/playwright.satellite.config.ts`): imagery and Google's credit on the route map, the credit behind "Data Sources" on the route and pin maps, the route map's zoom, drag and imagery limits, and the fallback to streets on the route, home and new work order maps, with pins still confirmable. The main browser suite runs without a key.
