// The kit's response schemas must stay the spec's: same properties, same required fields, same enums. A contract
// change that the kit does not follow fails here, before a host sees a false PASS or FAIL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { z } from "zod";
import { CONTRACT_VERSION, ERROR_CODES, LocatedStop, SPEC_SCHEMAS } from "../src/api.ts";

interface SpecSchema { properties?: Record<string, { enum?: string[] }>; required?: string[] }

const spec: unknown = parse(readFileSync(new URL("../../../docs/api/openapi-v1.yaml", import.meta.url), "utf8"), { maxAliasCount: -1 });
const schemas = z.object({ components: z.object({ schemas: z.record(z.string(), z.unknown()) }) }).parse(spec).components.schemas;

function specSchema(name: string): SpecSchema {
  const schema = schemas[name];
  assert.ok(typeof schema === "object" && schema !== null, `The spec has no schema ${name}`);
  return schema as SpecSchema;
}

test("the kit proves the spec's own version", () => {
  const version = z.object({ info: z.object({ version: z.string() }) }).parse(spec).info.version;
  assert.equal(CONTRACT_VERSION, version);
});

for (const [name, schema] of Object.entries(SPEC_SCHEMAS)) {
  test(`${name} mirrors the spec`, () => {
    const expected = specSchema(name);
    const shape = schema.shape as Record<string, z.ZodType>;
    assert.deepEqual(Object.keys(shape).sort(), Object.keys(expected.properties ?? {}).sort(), "properties");
    const required = Object.entries(shape).filter(([, field]) => !field.safeParse(undefined).success).map(([key]) => key).sort();
    assert.deepEqual(required, [...(expected.required ?? [])].sort(), "required");
  });
}

test("Problem error codes are the spec's", () => {
  assert.deepEqual([...ERROR_CODES].sort(), [...(specSchema("Problem").properties?.error?.enum ?? [])].sort());
});

test("LocatedStop sources are the spec's", () => {
  assert.deepEqual([...LocatedStop.shape.source.options].sort(), [...(specSchema("LocatedStop").properties?.source?.enum ?? [])].sort());
});

test("strict schemas refuse a field the spec does not define", () => {
  assert.equal(SPEC_SCHEMAS.WhoAmI.safeParse({ tenantId: "acme", extra: true }).success, false);
  assert.equal(SPEC_SCHEMAS.WhoAmI.safeParse({ tenantId: "acme" }).success, true);
});

test("the arrival buffer's fields are optional, and present ones are checked", () => {
  const stop = { appointmentId: "a", sequence: 0, plannedStart: "2026-10-12T14:00:00-05:00", plannedEnd: "2026-10-12T14:45:00-05:00" };
  assert.equal(SPEC_SCHEMAS.PlannedStop.safeParse(stop).success, true);
  assert.equal(SPEC_SCHEMAS.PlannedStop.safeParse({ ...stop, arrivalBufferStart: "2026-10-12T14:45:00-05:00" }).success, true);
  assert.equal(SPEC_SCHEMAS.PlannedStop.safeParse({ ...stop, arrivalBufferStart: "2026-10-12T14:45:00" }).success, false);
  const evaluation = { feasible: true, routes: [], skippedTechnicianDays: [], costCents: 0, overtimeMinutes: 0 };
  assert.equal(SPEC_SCHEMAS.RouteEvaluation.safeParse(evaluation).success, true);
  assert.equal(SPEC_SCHEMAS.RouteEvaluation.safeParse({ ...evaluation, stopsInsideBuffer: 2 }).success, true);
  assert.equal(SPEC_SCHEMAS.RouteEvaluation.safeParse({ ...evaluation, stopsInsideBuffer: -1 }).success, false);
});

test("unheld technician-days come with kept planned starts, each with a reason the spec names", () => {
  const evaluation = { feasible: false, routes: [], skippedTechnicianDays: [], costCents: 0, overtimeMinutes: 0 };
  const unheld = { technicianId: "tech-1", serviceDate: "2026-10-12", reason: "NO_ROOM_FOR_LUNCH" };
  assert.equal(SPEC_SCHEMAS.RouteEvaluation.safeParse({ ...evaluation, unheldTechnicianDays: [unheld] }).success, true);
  assert.equal(SPEC_SCHEMAS.RouteEvaluation.safeParse({ ...evaluation, unheldTechnicianDays: [{ ...unheld, reason: "LATE" }] }).success, false);
  assert.deepEqual([...SPEC_SCHEMAS.UnheldTechnicianDay.shape.reason.options].sort(),
    [...(specSchema("UnheldTechnicianDay").properties?.reason?.enum ?? [])].sort());
});

test("a skipped technician-day has a reason the spec names", () => {
  assert.deepEqual([...SPEC_SCHEMAS.SkippedTechnicianDay.shape.reason.options].sort(),
    [...(specSchema("SkippedTechnicianDay").properties?.reason?.enum ?? [])].sort());
});

test("a proposal's lower bound is optional and never above its cost", () => {
  const proposal = { proposalId: "p", inputRevision: "0".repeat(64), decision: "IMPROVED", reason: "COST_REDUCTION: lower fleet cost within policy", routes: [],
    unresolvedAppointmentIds: [], skippedTechnicianDays: [], costCents: 18942, overtimeMinutes: 0 };
  assert.equal(SPEC_SCHEMAS.DailyProposal.safeParse(proposal).success, true);
  for (const [costLowerBoundCents, valid] of [[0, true], [18942, true], [18943, false], [-1, false], [null, false]] as const)
    assert.equal(SPEC_SCHEMAS.DailyProposal.safeParse({ ...proposal, costLowerBoundCents }).success, valid, String(costLowerBoundCents));
});

test("a route says how busy its technician is with both numbers or with none", () => {
  const route = { technicianId: "tech-1", serviceDate: "2026-10-12", stops: [] };
  for (const [minutes, valid] of [[{}, true], [{ paidMinutes: 108, regularMinutes: 540 }, true], [{ paidMinutes: 0, regularMinutes: 0 }, true], [{ paidMinutes: 540, regularMinutes: 540 }, true],
    [{ paidMinutes: 541, regularMinutes: 540 }, false], [{ paidMinutes: 108 }, false], [{ regularMinutes: 540 }, false], [{ paidMinutes: -1, regularMinutes: 540 }, false],
    [{ paidMinutes: null, regularMinutes: null }, false]] as const)
    assert.equal(SPEC_SCHEMAS.PlannedRoute.safeParse({ ...route, ...minutes }).success, valid, JSON.stringify(minutes));
});

test("instants must carry an offset", () => {
  assert.equal(SPEC_SCHEMAS.Hold.safeParse({ holdId: "h", offerId: "o", expiresAt: "2026-10-12T15:10:00" }).success, false);
  assert.equal(SPEC_SCHEMAS.Hold.safeParse({ holdId: "h", offerId: "o", expiresAt: "2026-10-12T15:10:00-05:00" }).success, true);
  assert.equal(SPEC_SCHEMAS.Hold.safeParse({ holdId: "h", offerId: "o", expiresAt: "2026-10-12T20:10:00.123456Z" }).success, true);
});
