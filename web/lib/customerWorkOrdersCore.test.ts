import { test } from "node:test";
import assert from "node:assert/strict";
import { neighbours, shortDate, visitText, workOrderState } from "./customerWorkOrdersCore";

test("a waiting work order is unassigned, or a follow-up until the call is settled", () => {
  assert.equal(workOrderState("PENDING", null), "UNASSIGNED");
  assert.equal(workOrderState("PENDING", "PENDING"), "FOLLOW_UP");
  assert.equal(workOrderState("PENDING", "CONTACTED"), "FOLLOW_UP");
  assert.equal(workOrderState("PENDING", "RESOLVED"), "UNASSIGNED");
  assert.equal(workOrderState("SCHEDULED", "PENDING"), "SCHEDULED");
  assert.equal(workOrderState("CANCELLED", null), "CANCELLED");
});

test("a visit without a day says so instead of showing one", () => {
  assert.equal(visitText("UNASSIGNED", null), "Not scheduled yet");
  assert.equal(visitText("SCHEDULED", null), "Not recorded");
  assert.equal(visitText("CANCELLED", null), "Cancelled before it was scheduled");
  assert.equal(visitText("SCHEDULED", "2026-12-22"), "Scheduled for 12/22/26");
  assert.equal(visitText("COMPLETED", "2026-12-02"), "Completed on 12/02/26");
  assert.throws(() => shortDate("soon"));
});

test("previous and next stop at the list's ends", () => {
  assert.deepEqual(neighbours([30, 20, 10], 20), { previous: 30, next: 10 });
  assert.deepEqual(neighbours([30, 20, 10], 30), { previous: null, next: 20 });
  assert.deepEqual(neighbours([30, 20, 10], 10), { previous: 20, next: null });
  assert.deepEqual(neighbours([], 10), { previous: null, next: null });
});
