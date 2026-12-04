import { test } from "node:test";
import assert from "node:assert/strict";
import { rememberedDay, SCHEDULE_DAY_COOKIE, scheduleDayCookie } from "./scheduleDayCore";

test("a remembered day is used only when it is a real calendar date", () => {
  assert.equal(rememberedDay("2026-10-07"), "2026-10-07");
  assert.equal(rememberedDay(undefined), null);
  assert.equal(rememberedDay(""), null);
  assert.equal(rememberedDay("2026-13-40"), null);
  assert.equal(rememberedDay("yesterday"), null);
  assert.equal(rememberedDay("2026-10-07; Path=/"), null);
});

test("the day is kept for the whole portal and this session only", () => {
  assert.equal(scheduleDayCookie("2026-10-07"), `${SCHEDULE_DAY_COOKIE}=2026-10-07; Path=/; SameSite=Lax`);
  assert.doesNotMatch(scheduleDayCookie("2026-10-07"), /Max-Age|Expires/i);
  assert.throws(() => scheduleDayCookie("not-a-day"));
});
