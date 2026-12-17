import assert from "node:assert/strict";
import test from "node:test";
import { createAddressCandidateBatch, evaluateAddressCandidateBatch, generateRealTestInputs, initialAddressRandomState,
  reverseTestAddress, type GeneratedTestLocation } from "./bookingTestAddresses";
import { haversineMiles } from "./geo";

const config = { count: 3, seed: 42, policy: "earliest" as const, weights: [1, 1, 1, 1], radiusMi: 30 as const, metroId: "metro-omaha", source: "GENERATED" as const };
const area = { radiusMi: 65, depots: [{ lat: 41.2565, lng: -95.9345 }] };
const location = (lat: number, lng: number): GeneratedTestLocation => ({ slug: `${lat}:${lng}`, neighborhood: "Omaha", line1: `${Math.abs(Math.round(lat * 100000))} Test Road`, city: "Omaha", state: "Nebraska", postalCode: "68102", lat, lng });

test("candidate batches persist deterministic random state and rotate fairly across missing ordinals", () => {
  const initial = initialAddressRandomState(config);
  const first = createAddressCandidateBatch(config, area, new Set(), initial, 0, 2);
  const replay = createAddressCandidateBatch(config, area, new Set(), initial, 0, 2);
  assert.deepEqual(first, replay);
  assert.deepEqual(first.candidates.map(candidate => candidate.ordinal), [0, 1]);
  const second = createAddressCandidateBatch(config, area, new Set([0, 1]), first.randomState, first.roundRobinCursor, 2);
  assert.deepEqual(second.candidates.map(candidate => candidate.ordinal), [2]);
});

test("candidate sampling is deterministic and remains inside the selected run radius", () => {
  for (const radiusMi of [10, 20, 30, 45, 65] as const) {
    const selectedArea = { ...area, radiusMi };
    const first = createAddressCandidateBatch(config, selectedArea, new Set(), initialAddressRandomState(config), 0, 3);
    const replay = createAddressCandidateBatch(config, selectedArea, new Set(), initialAddressRandomState(config), 0, 3);
    assert.deepEqual(first, replay);
    assert.ok(first.candidates.every(candidate => selectedArea.depots.some(depot =>
      haversineMiles(candidate.lat, candidate.lng, depot.lat, depot.lng) <= radiusMi)));
  }
});

test("reverse-geocoded locations outside the selected run radius are rejected", async () => {
  const selectedArea = { ...area, radiusMi: 10 };
  const depot = selectedArea.depots[0];
  assert.ok(depot);
  const pending = createAddressCandidateBatch(config, selectedArea, new Set(), initialAddressRandomState(config), 0, 1).candidates;
  const accepted = await evaluateAddressCandidateBatch(pending, selectedArea, { addresses: new Set(), coordinates: new Set() }, {
    reverse: async () => location(depot.lat + 20 / 69, depot.lng),
    routable: async candidates => new Set(candidates.map(candidate => candidate.id)),
  });
  assert.deepEqual(accepted, []);
});

test("a recovered pending batch rejects duplicate and unroutable results without changing its candidates", async () => {
  const pending = createAddressCandidateBatch(config, area, new Set(), initialAddressRandomState(config), 0, 3).candidates;
  const firstLocation = location(41.25, -95.95);
  let call = 0;
  const accepted = await evaluateAddressCandidateBatch(pending, area, { addresses: new Set(), coordinates: new Set() }, {
    reverse: async () => ++call <= 2 ? firstLocation : location(41.26, -95.96),
    routable: async candidates => new Set(candidates.filter(candidate => candidate.id !== "2").map(candidate => candidate.id)),
  });
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0]?.ordinal, 0);
  assert.deepEqual(pending, createAddressCandidateBatch(config, area, new Set(), initialAddressRandomState(config), 0, 3).candidates);
});

test("explicit seeds produce deterministic unique routable real-address inputs", async () => {
  const generate = () => generateRealTestInputs(config, area, { addresses: new Set(), coordinates: new Set() }, {
    reverse: async (lat, lng) => location(lat, lng), routable: async candidates => new Set(candidates.map(candidate => candidate.id)),
  });
  const first = await generate(), second = await generate();
  assert.deepEqual(first, second);
  assert.equal(new Set(first.map(input => input.location.line1)).size, config.count);
  assert.ok(first.every(input => input.location.line1.match(/^\d+ /) && input.location.city && input.location.state && input.location.postalCode));
});

test("collisions and unroutable candidates are rejected before later candidates succeed", async () => {
  let calls = 0;
  const inputs = await generateRealTestInputs({ ...config, count: 1 }, area, { addresses: new Set(["1 blocked road|omaha|nebraska|68102"]), coordinates: new Set() }, {
    reverse: async (lat, lng) => ++calls === 1 ? { ...location(lat, lng), line1: "1 Blocked Road" } : location(lat, lng),
    routable: async candidates => calls === 2 ? new Set<string>() : new Set(candidates.map(candidate => candidate.id)),
  });
  assert.equal(inputs.length, 1); assert.ok(calls >= 3); assert.notEqual(inputs[0]?.location.line1, "1 Blocked Road");
});

test("attempt exhaustion reports an exact shortfall and returns no partial inputs", async () => {
  let calls = 0;
  await assert.rejects(generateRealTestInputs({ ...config, count: 2 }, area, { addresses: new Set(), coordinates: new Set() }, {
    reverse: async () => { calls++; return null; }, routable: async () => new Set(),
  }), /generated 0 of 2.*shortfall 2.*No run was saved/);
  assert.equal(calls, 200);
});

test("malformed or incomplete Nominatim responses are rejected", async () => {
  const original = globalThis.fetch;
  try {
    for (const body of [null, {}, { lat: "NaN", lon: "-95", address: {} }, { lat: "41", lon: "-95", address: { house_number: "1", road: "Main", state: "Nebraska", postcode: "68102", country_code: "us" } }]) {
      globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
      assert.equal(await reverseTestAddress("http://nominatim.test", 41, -95, new AbortController().signal), null);
    }
  } finally { globalThis.fetch = original; }
});

/** The reverse lookup for `body`, as the local Nominatim would answer it. */
async function reverseWith(body: unknown) {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
    return await reverseTestAddress("http://nominatim.test", 41.25, -95.96, new AbortController().signal);
  } finally { globalThis.fetch = original; }
}
const omaha = { lat: "41.2526", lon: "-95.9605", address: { house_number: "3206", road: "Leavenworth Street", city: "Omaha", postcode: "68105", country_code: "us" } };
const withAddress = (body: typeof omaha, address: Record<string, string>) => ({ ...body, address: { ...body.address, ...address } });

test("a result without a state takes the state of its ZIP, never the metro's", async () => {
  assert.equal((await reverseWith(omaha))?.state, "NE");
  assert.equal((await reverseWith(withAddress(omaha, { city: "Council Bluffs", postcode: "51501" })))?.state, "IA");
  assert.equal((await reverseWith(withAddress(omaha, { city: "Rock Port", postcode: "64482-1234" })))?.state, "MO");
});

test("the Iowa address the local Nominatim returned without a state is labeled IA", async () => {
  // Run 0ca4b117 stored this response as "1754 325th Street, Cincinnati Township, NE 51555".
  const location = await reverseWith({ lat: "41.5357759", lon: "-95.9650536", address: { house_number: "1754", road: "325th Street",
    municipality: "Cincinnati Township", county: "Harrison County", postcode: "51555", country: "United States", country_code: "us" } });
  assert.equal(location?.state, "IA");
  assert.equal(location?.slug, "1754 325th street|cincinnati township|ia|51555");
});

test("a reported state must agree with the ZIP", async () => {
  assert.equal((await reverseWith(withAddress(omaha, { state: "Iowa", postcode: "51555" })))?.state, "IA");
  assert.equal((await reverseWith(withAddress(omaha, { "ISO3166-2-lvl4": "US-NE" })))?.state, "NE");
  assert.equal(await reverseWith(withAddress(omaha, { state: "Nebraska", postcode: "51555" })), null);
  assert.equal(await reverseWith(withAddress(omaha, { "ISO3166-2-lvl4": "US-IA" })), null);
  assert.equal(await reverseWith(withAddress(omaha, { state: "Nebraska", "ISO3166-2-lvl4": "US-IA" })), null);
  assert.equal(await reverseWith(withAddress(omaha, { state: "Atlantis" })), null);
});

test("an address whose state cannot be established is rejected", async () => {
  for (const postcode of ["6810", "68105-12", "ABCDE", "68105;68106", "00001", "96201"])
    assert.equal(await reverseWith(withAddress(omaha, { postcode })), null, postcode);
});
