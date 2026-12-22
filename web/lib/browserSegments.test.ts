import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { load } from "js-yaml";
import { z } from "zod";
import { BROWSER_SEGMENTS, browserSegmentFiles } from "./browserSegments";

const specs = readdirSync("tests").filter(name => name.endsWith(".spec.ts"));
const matches = (name: string, patterns: string[]) => patterns.some(pattern => matchesGlob(name, pattern));
const filesOf = (segment: string | undefined) => {
  const { testMatch, testIgnore } = browserSegmentFiles(segment);
  return specs.filter(name => matches(name, testMatch) && !matches(name, testIgnore));
};

test("every browser spec runs in exactly one segment", () => {
  assert.ok(specs.length > 0, "no browser specs found");
  assert.deepEqual(filesOf(undefined), specs);
  for (const name of specs) {
    const segments = BROWSER_SEGMENTS.filter(segment => filesOf(segment).includes(name));
    assert.equal(segments.length, 1, `${name} runs in ${segments.length ? segments.join(" and ") : "no segment"}`);
  }
});

test("every pattern of a segment still names a spec", () => {
  for (const segment of BROWSER_SEGMENTS)
    for (const pattern of browserSegmentFiles(segment).testMatch)
      assert.ok(specs.some(name => matchesGlob(name, pattern)), `${segment}: ${pattern} matches no spec`);
});

test("a spec no segment names runs in the last one", () => {
  const { testMatch, testIgnore } = browserSegmentFiles("other");
  assert.ok(matches("aNewPage.spec.ts", testMatch) && !matches("aNewPage.spec.ts", testIgnore));
});

test("an unknown segment is refused instead of running nothing", () => {
  for (const segment of ["", "Schedule", "toString"]) assert.throws(() => browserSegmentFiles(segment), /Unknown UI_SEGMENT/);
});

test("CI runs every segment, and the satellite maps in one of them", () => {
  const workflow = z.object({ jobs: z.object({ "browser-regressions": z.object({
    strategy: z.object({ "fail-fast": z.literal(false), matrix: z.object({ segment: z.array(z.string()) }) }),
    steps: z.array(z.object({ run: z.string().optional(), if: z.string().optional(), env: z.record(z.string(), z.string()).optional() })),
  }) }) }).parse(load(readFileSync(join("..", ".github", "workflows", "ci.yml"), "utf8")));
  const { strategy, steps } = workflow.jobs["browser-regressions"];
  assert.deepEqual(strategy.matrix.segment, BROWSER_SEGMENTS);
  assert.equal(steps.find(step => /npm run test:ui(\s|$)/.test(step.run ?? ""))?.env?.UI_SEGMENT, "${{ matrix.segment }}");
  const satellite = /matrix\.segment == '([^']+)'/.exec(steps.find(step => step.run?.includes("test:ui:satellite"))?.if ?? "")?.[1];
  assert.ok(satellite && BROWSER_SEGMENTS.includes(satellite), `the satellite maps run in "${satellite}", which is no segment`);
});
