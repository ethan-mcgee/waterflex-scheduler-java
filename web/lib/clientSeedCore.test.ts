import { test } from "node:test";
import assert from "node:assert/strict";
import { seedPlan } from "./clientSeedCore";

const both = { reasonCodes: true, accounts: true };
const none = { reasonCodes: false, accounts: false };

test("a new client is set up, loaded, and set up again to qualify its technicians for the codes", () => {
  const plan = seedPlan("Hurst Water", { clientExists: false, reasonCodes: 0, accounts: 0 }, both);
  assert.deepEqual(plan.steps, ["setup", "reason-codes", "accounts", "setup"]);
  assert.deepEqual(plan.notes, []);
});

test("a client already loaded is left alone, so portal edits to its codes survive a restart", () => {
  const plan = seedPlan("Hurst Water", { clientExists: true, reasonCodes: 55, accounts: 5886 }, both);
  assert.deepEqual(plan.steps, []);
  assert.equal(plan.notes.length, 2);
  assert.match(plan.notes[0] ?? "", /Kept Hurst Water's 55 reason codes/);
  assert.match(plan.notes[1] ?? "", /Kept Hurst Water's 5886 accounts/);
});

test("without its files a new client is still set up, and each missing file is named", () => {
  const plan = seedPlan("Hurst Water", { clientExists: false, reasonCodes: 0, accounts: 0 }, none);
  assert.deepEqual(plan.steps, ["setup"]);
  assert.match(plan.notes[0] ?? "", /No reason-codes\.csv/);
  assert.match(plan.notes[1] ?? "", /No accounts\.csv/);
});

test("files added later are loaded on the next start, and only what the client lacks", () => {
  assert.deepEqual(seedPlan("Hurst Water", { clientExists: true, reasonCodes: 0, accounts: 0 }, both).steps, ["reason-codes", "accounts", "setup"]);
  assert.deepEqual(seedPlan("Hurst Water", { clientExists: true, reasonCodes: 55, accounts: 0 }, both).steps, ["accounts"]);
  assert.deepEqual(seedPlan("Hurst Water", { clientExists: true, reasonCodes: 0, accounts: 5886 }, { reasonCodes: true, accounts: false }).steps,
    ["reason-codes", "setup"]);
});
