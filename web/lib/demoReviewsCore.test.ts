import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_RESULT_CODES, demoWorkOrderType, planDemoReviews } from "./demoReviewsCore";

const visits = Array.from({ length: 30 }, (_, index) => ({ jobId: `demo-${1001 + Math.floor(index / 3)}-job-${index % 3 + 1}`, startMin: 840, durationMin: 180, equipment: index % 2 === 0 ? { id: `e${index}`, description: "Softener" } : null }));
const products = [{ id: "p1", name: "Filter", unitPrice: "12.5000", taxable: true }, { id: "p2", name: "Fee", unitPrice: "3.0000", taxable: false }];
const plan = planDemoReviews(visits, products);

test("the demo's reviews are the same each time, one per finished visit", () => {
  assert.deepEqual(planDemoReviews(visits, products), plan);
  assert.deepEqual(plan.map(review => review.jobId), visits.map(visit => visit.jobId));
});

test("each has one to three different known codes and an actual time inside its day", () => {
  const known = new Set<string>(DEMO_RESULT_CODES.map(code => code.code));
  for (const review of plan) {
    assert.ok(review.resultCodes.length >= 1 && review.resultCodes.length <= 3);
    assert.equal(new Set(review.resultCodes).size, review.resultCodes.length);
    assert.ok(review.resultCodes.every(code => known.has(code)));
    assert.ok(review.startMin < review.endMin && review.endMin <= 1440);
  }
  assert.ok(plan.some(review => review.resultCodes.length === 3) && plan.some(review => review.notes === null));
});

test("a taxed charge's tax stays unknown, and a client without products has no charges", () => {
  const charges = plan.flatMap(review => review.charge === null ? [] : [review.charge]);
  assert.ok(charges.length > 0);
  for (const charge of charges) assert.equal(charge.tax, charge.productId === "p1" ? null : "0.00");
  assert.ok(planDemoReviews(visits, []).every(review => review.charge === null));
  assert.ok(plan.every(review => review.equipment === null || visits.some(visit => visit.jobId === review.jobId && visit.equipment?.id === review.equipment?.equipmentId)));
});

test("only a demo visit is given a type or a review", () => {
  assert.match(demoWorkOrderType("demo-1001-job-1"), /^(Service|Maintenance|Installation)$/);
  assert.throws(() => demoWorkOrderType("cmabc123"), /not a demo visit/);
});
