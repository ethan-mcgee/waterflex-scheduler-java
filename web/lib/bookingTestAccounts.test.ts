import { test } from "node:test";
import assert from "node:assert/strict";
import { drawTestAccounts, historyCodeWeights, type TestAccount } from "./bookingTestAccounts";
import { addressKey, coordinateKey } from "./bookingTestAddresses";

// Fictional accounts around a depot in Paso Robles; a degree of latitude is about 69 miles.
const DEPOT = { lat: 35.6266, lng: -120.691 };
const account = (number: number, milesNorth: number): TestAccount => ({ accountNumber: String(990000 + number), line1: `${number} Test Lane`,
  line2: null, city: "PASO ROBLES", state: "CA", postalCode: "93446", lat: DEPOT.lat + milesNorth / 69, lng: DEPOT.lng });
const near = Array.from({ length: 30 }, (_, index) => account(index + 1, 1 + index * 0.2));
const plans = (count: number) => Array.from({ length: count }, (_, ordinal) => ({ ordinal, serviceCode: "X01", selectionUnit: 0.5 }));
const none = { addresses: new Set<string>(), coordinates: new Set<string>() };
const drawn = (result: ReturnType<typeof drawTestAccounts>) => {
  if (!("inputs" in result)) throw new Error(`Expected a draw, got a shortfall of ${JSON.stringify(result.shortfall)}`);
  return result.inputs;
};

test("an accounts draw is fixed by its seed, whatever order the accounts were read in, and never repeats an account", () => {
  const first = drawn(drawTestAccounts(near, plans(10), 7, 30, [DEPOT], none));
  assert.deepEqual(drawn(drawTestAccounts([...near].reverse(), plans(10), 7, 30, [DEPOT], none)), first);
  assert.notDeepEqual(drawn(drawTestAccounts(near, plans(10), 8, 30, [DEPOT], none)).map(input => input.location.accountNumber),
    first.map(input => input.location.accountNumber));
  assert.equal(new Set(first.map(input => input.location.accountNumber)).size, 10);
  assert.deepEqual(first.map(input => input.ordinal), Array.from({ length: 10 }, (_, index) => index));
  const sample = first[0];
  if (sample === undefined) throw new Error("No first request");
  assert.equal(sample.location.slug, `account-${sample.location.accountNumber}`);
  assert.equal("line2" in sample.location, false, "an account without a second line has none, not an empty one");
});

test("only accounts within the radius of a depot, and at no taken address or pin, are drawn", () => {
  const far = account(99, 40);
  const inputs = drawn(drawTestAccounts([...near, far], plans(30), 1, 10, [DEPOT], none));
  assert.ok(inputs.every(input => input.location.accountNumber !== far.accountNumber));
  // The fixture accounts lie about 1 + 0.2 * index miles north, so 5.1 miles (between two of them) holds indexes 0 to 20.
  assert.deepEqual(drawTestAccounts(near, plans(30), 1, 5.1, [DEPOT], none), { shortfall: { eligible: 21, needed: 30 } });

  const [booked, samePin] = [near[0], near[1]];
  if (booked === undefined || samePin === undefined) throw new Error("Missing fixture accounts");
  const taken = { addresses: new Set([addressKey(booked)]), coordinates: new Set([coordinateKey(samePin)]) };
  const left = drawn(drawTestAccounts(near, plans(28), 3, 30, [DEPOT], taken));
  assert.ok(left.every(input => input.location.accountNumber !== booked.accountNumber && input.location.accountNumber !== samePin.accountNumber));
});

test("two accounts at one pin count once, and too few eligible accounts refuse the run with the counts", () => {
  const [one] = near;
  if (one === undefined) throw new Error("Missing fixture account");
  const twin = { ...one, accountNumber: "999999", line1: "Unit B" };
  assert.deepEqual(drawTestAccounts([one, twin], plans(2), 1, 30, [DEPOT], none), { shortfall: { eligible: 1, needed: 2 } });
  assert.deepEqual(drawTestAccounts(near, plans(31), 1, 30, [DEPOT], none), { shortfall: { eligible: 30, needed: 31 } });
  assert.deepEqual(drawTestAccounts(near, plans(1), 1, 30, [], none), { shortfall: { eligible: 0, needed: 1 } }, "no depot, no area");
});

test("the code mix weights active codes by their history and leaves out codes without one", () => {
  assert.deepEqual(historyCodeWeights([
    { code: "X01", active: true, historyCount: 300 },
    { code: "B01", active: true, historyCount: 41 },
    { code: "S37", active: true, historyCount: null },
    { code: "H08", active: true, historyCount: 0 },
    { code: "R15", active: false, historyCount: 900 },
  ]), [{ code: "B01", weight: 41 }, { code: "X01", weight: 300 }]);
  assert.deepEqual(historyCodeWeights([{ code: "A", active: true, historyCount: null }]), []);
});
