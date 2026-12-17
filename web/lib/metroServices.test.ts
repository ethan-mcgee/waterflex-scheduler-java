import { test } from "node:test";
import assert from "node:assert/strict";
import { nominatimUrlFor, parseMetroUrls, tilesUrlFor } from "./metroServices";

test("a portal serving one region uses its one lookup and tile set for every metro", () => {
  assert.equal(nominatimUrlFor("metro-omaha", {}), "http://localhost:8082");
  assert.equal(nominatimUrlFor("any-fixture-metro", { NOMINATIM_URL: "http://nominatim:8080" }), "http://nominatim:8080");
  assert.equal(tilesUrlFor("metro-omaha", {}), "http://localhost:8083/omaha");
  assert.equal(tilesUrlFor("metro-omaha", { TILES_METRO_URLS: "  " }), "http://localhost:8083/omaha");
});

test("a portal serving several regions gives each metro its own services, and an unlisted metro none", () => {
  const env = {
    NOMINATIM_URL: "http://nominatim:8080",
    NOMINATIM_METRO_URLS: "metro-omaha=http://nominatim:8080, metro-paso-robles=http://nominatim-paso-robles:8080/",
    TILES_METRO_URLS: "metro-omaha=http://localhost:8083/omaha,metro-paso-robles=http://localhost:8093/omaha",
  };
  assert.equal(nominatimUrlFor("metro-paso-robles", env), "http://nominatim-paso-robles:8080");
  assert.equal(tilesUrlFor("metro-paso-robles", env), "http://localhost:8093/omaha");
  assert.equal(nominatimUrlFor("metro-lincoln", env), null, "never Omaha's lookup for another region");
  assert.equal(tilesUrlFor("metro-lincoln", env), null);
});

test("a malformed metro list is refused, not partly read", () => {
  assert.throws(() => parseMetroUrls("metro-omaha", "TILES_METRO_URLS"), /not metro=url/);
  assert.throws(() => parseMetroUrls("metro-omaha=", "TILES_METRO_URLS"), /not metro=url/);
  assert.throws(() => parseMetroUrls("metro-omaha=ftp://tiles", "TILES_METRO_URLS"), /http or https/);
  assert.throws(() => parseMetroUrls("metro-omaha=not a url", "TILES_METRO_URLS"), /invalid URL/);
  assert.throws(() => parseMetroUrls("a=http://x,a=http://y", "NOMINATIM_METRO_URLS"), /lists a twice/);
  assert.deepEqual([...parseMetroUrls("a=http://x,,", "NOMINATIM_METRO_URLS")], [["a", "http://x"]]);
});
