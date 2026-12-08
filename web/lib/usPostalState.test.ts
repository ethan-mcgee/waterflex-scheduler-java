import assert from "node:assert/strict";
import test from "node:test";
import { stateCodeFor, stateForZip } from "./usPostalState";

test("ZIP prefixes map to their state at each range boundary", () => {
  for (const [zip, state] of [["50001", "IA"], ["52899", "IA"], ["63001", "MO"], ["65899", "MO"], ["68001", "NE"], ["69399", "NE"],
    ["90001", "CA"], ["96199", "CA"], ["73301", "TX"], ["73201", "OK"], ["20001", "DC"], ["20101", "VA"], ["99501", "AK"],
    ["51555-1234", "IA"], [" 68105 ", "NE"]] as const)
    assert.equal(stateForZip(zip), state, zip);
});

test("prefixes without a state and malformed ZIPs have no state", () => {
  for (const zip of ["00001", "00601", "09001", "52901", "69401", "96201", "96901", "", "6810", "681055", "68105-12", "68 105", "ABCDE"])
    assert.equal(stateForZip(zip), null, zip);
});

test("state names, codes and ISO codes map to the two-letter code", () => {
  for (const [value, code] of [["Iowa", "IA"], ["  new   york ", "NY"], ["District of Columbia", "DC"], ["NE", "NE"], ["mo", "MO"],
    ["US-IA", "IA"], ["us-ne", "NE"]] as const)
    assert.equal(stateCodeFor(value), code, value);
  for (const value of ["Atlantis", "US-PR", "Puerto Rico", "constructor", "toString", "", "USA"]) assert.equal(stateCodeFor(value), null, value);
});
