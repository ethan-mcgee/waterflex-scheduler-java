import { test } from "node:test";
import assert from "node:assert/strict";
import { openingView, rememberedDay, rememberedView, SCHEDULE_DAY_COOKIE, SCHEDULE_VIEW_COOKIE, scheduleDayCookie, scheduleViewCookie } from "./scheduleMemoryCore";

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

test("a remembered view is used only when it is one of the schedule's views", () => {
  assert.equal(rememberedView("map"), "map");
  assert.equal(rememberedView("dual"), "dual");
  assert.equal(rememberedView("day"), "day");
  assert.equal(rememberedView(undefined), null);
  assert.equal(rememberedView("week"), null);
  assert.equal(scheduleViewCookie("dual"), `${SCHEDULE_VIEW_COOKIE}=dual; Path=/; SameSite=Lax`);
});

test("a link's own view wins, a bare link opens the remembered one, and placing a job always has the calendar", () => {
  const open = (asked: string | undefined, remembered: "day" | "map" | "dual" | null, needsCalendar = false, legacyWeek = false) =>
    openingView({ asked, remembered, needsCalendar, legacyWeek });
  assert.equal(open("day", "map"), "day");
  assert.equal(open("dual", "map"), "dual");
  assert.equal(open("week", "map"), "day");
  assert.equal(open(undefined, "map", false, true), "day");
  assert.equal(open(undefined, "map"), "map");
  assert.equal(open(undefined, "dual"), "dual");
  assert.equal(open(undefined, null), "day");
  assert.equal(open(undefined, "map", true), "day");
  assert.equal(open(undefined, "dual", true), "dual");
});
