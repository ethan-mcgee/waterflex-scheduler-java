package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Required;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static dev.waterflex.scheduler.optimizer.TechRoute.LunchOrder.DRIVE_THEN_LUNCH;
import static dev.waterflex.scheduler.optimizer.TechRoute.LunchOrder.LUNCH_THEN_DRIVE;
import static org.junit.jupiter.api.Assertions.*;

/**
 * The unpaid lunch break in both route timings, case by case: where the lunch is taken under each lunch order, what it
 * does to paid time, and that the scoring timing and the independent validator report the same lunch. Every road takes
 * {@code drive} minutes.
 */
class LunchTimingTest {
    /**
     * The technician is done at the first customer at 10:00 and the second customer's window opens at 12:00. Drive then
     * lunch reaches the second customer at 10:30 and eats there while it waits, so its job starts at 12:00.
     */
    @Test void driveThenLunchAbsorbsWaitingAtTheNextCustomer() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60, DRIVE_THEN_LUNCH),
                visit("a", "09:00", "10:00", 60), visit("b", "12:00", "14:00", 60)));
        var result = agreed(day);
        assertEquals(at("11:00"), result.lunches().get("t"), "lunch at the second customer, before its job");
        assertEquals(at("09:30"), result.arrivals().get("a"));
        assertEquals(at("12:00"), result.arrivals().get("b"));
        // Leaves at 09:00 (the delay absorbs half an hour of the wait), back at 13:30, less the unpaid hour.
        assertEquals(210, result.paidMinutes());
    }

    /**
     * The same day under lunch then drive: the technician waits at the first customer until 11:00, eats there, and only
     * then drives on, so the second job starts at 12:30. The departure is delayed by the 59 minutes the first window
     * still allows: leaves at 09:29, back at 14:00, less the unpaid hour.
     */
    @Test void lunchThenDriveEatsAtTheFirstCustomerAndDrivesAfter() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60, LUNCH_THEN_DRIVE),
                visit("a", "09:00", "10:00", 60), visit("b", "12:00", "14:00", 60)));
        var result = agreed(day);
        assertEquals(at("11:00"), result.lunches().get("t"), "lunch at the first customer, before the drive on");
        assertEquals(at("09:59"), result.arrivals().get("a"));
        assertEquals(at("12:30"), result.arrivals().get("b"), "the drive follows the lunch");
        assertEquals(211, result.paidMinutes());
    }

    /**
     * The only job starts after the lunch window closes, so under either order the lunch is taken off the clock at the
     * start point before leaving.
     */
    @Test void lunchAtTheStartPointWhenTheFirstJobIsAfterTheWindow() {
        for (TechRoute.LunchOrder order : TechRoute.LunchOrder.values()) {
            DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60, order), visit("a", "14:00", "15:00", 60)));
            var result = agreed(day);
            assertEquals(at("11:00"), result.lunches().get("t"), order.name());
            assertEquals(at("13:30"), Required.value(result.segments().get("t")).getFirst().departure(), order.name());
            assertEquals(120, result.paidMinutes(), order + ": a lunch before leaving is outside paid time");
        }
    }

    /**
     * The day's work is over before the lunch window opens: under either order the lunch is taken off the clock back
     * at the end point, so no technician waits at a customer for it.
     */
    @Test void lunchAtTheEndPointWhenTheDayEndsBeforeTheWindow() {
        for (TechRoute.LunchOrder order : TechRoute.LunchOrder.values()) {
            DayPlan day = plan(30, route("t", lunch("12:00", "14:00", 60, order), visit("a", "08:30", "09:30", 60)));
            var result = agreed(day);
            assertEquals(at("12:00"), result.lunches().get("t"), order.name());
            assertEquals(120, result.paidMinutes(), order.name());
        }
    }

    /**
     * The first job ends at 10:00 and the lunch must start by 10:15: only a lunch at that customer, before the half
     * hour drive on, starts in time. Lunch then drive takes it; drive then lunch would reach the next customer at 10:30,
     * past the latest start, so that day has no room for its lunch and the relaxed walk says by how much.
     */
    @Test void onlyALunchBeforeTheDriveOnStartsInTime() {
        DayPlan day = plan(30, route("t", lunch("10:00", "11:15", 60, LUNCH_THEN_DRIVE),
                visit("a", "09:00", "09:30", 60), visit("b", "11:00", "12:00", 30)));
        var result = agreed(day);
        assertEquals(at("10:00"), result.lunches().get("t"));
        assertEquals(at("11:30"), result.arrivals().get("b"));
        assertEquals(180, result.paidMinutes(), "08:30 to 12:30 less the unpaid hour");

        DayPlan driveFirst = plan(30, route("t", lunch("10:00", "11:15", 60, DRIVE_THEN_LUNCH),
                visit("a", "09:00", "09:30", 60), visit("b", "11:00", "12:00", 30)));
        assertFalse(RouteEvaluator.evaluate(driveFirst).feasible());
        var relaxed = RouteTimeline.evaluate(driveFirst.getFacts(), Required.value(driveFirst.getRoutes().getFirst()), false);
        assertEquals(900, relaxed.violations().lunchSeconds(), "eaten on arrival at 10:30, a quarter hour past 10:15");
        assertEquals(900, relaxed.hardPenalty());
    }

    /**
     * A four hour job across the whole lunch window leaves no room for the lunch: the route breaks a hard rule. The
     * relaxed walk breaks it where the order puts the lunch: after the job, or before it at the cost of a late start.
     */
    @Test void aJobThroughTheWholeWindowLeavesNoRoomForLunch() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60, LUNCH_THEN_DRIVE), visit("a", "10:00", "10:30", 240)));
        assertFalse(RouteEvaluator.evaluate(day).feasible());
        TechRoute route = Required.value(day.getRoutes().getFirst());
        var relaxed = RouteTimeline.evaluate(day.getFacts(), route, false);
        // The relaxed walk takes the lunch when the job ends at 14:00, two hours past the latest start of 12:00.
        assertEquals(7200, relaxed.violations().lunchSeconds());
        assertEquals(7200, relaxed.hardPenalty(), "lunch is the only rule broken");
        var reading = Required.value(DayScoreCalculator.violations(day).getFirst());
        assertEquals(7200, reading.lunchSeconds());
        assertFalse(reading.holds());
        assertFalse(Required.value(DayScoreCalculator.routes(day).getFirst()).holds());

        DayPlan driveFirst = plan(30, route("t", lunch("11:00", "13:00", 60, DRIVE_THEN_LUNCH), visit("a", "10:00", "10:30", 240)));
        assertFalse(RouteEvaluator.evaluate(driveFirst).feasible());
        var before = RouteTimeline.evaluate(driveFirst.getFacts(), Required.value(driveFirst.getRoutes().getFirst()), false);
        // Arrives at 10:00, eats from 11:00 to 12:00, and starts the job at 12:00, an hour and a half past its window.
        assertEquals(0, before.violations().lunchSeconds());
        assertEquals(5401, before.violations().latenessSeconds());
        assertEquals(5401, before.hardPenalty());
    }

    /** A technician with no work takes the lunch at its earliest start, wherever they are, under either order. */
    @Test void aRouteWithoutVisitsReportsTheEarliestLunch() {
        for (TechRoute.LunchOrder order : TechRoute.LunchOrder.values()) {
            DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60, order)));
            var result = agreed(day);
            assertEquals(Map.of("t", at("11:00")), result.lunches(), order.name());
            assertEquals(0, result.paidMinutes(), order.name());
        }
    }

    /** A day without a lunch reports none and keeps its timing: the lunch is only ever what the day carries. */
    @Test void aDayWithoutLunchReportsNone() {
        DayPlan day = plan(30, route("t", null, visit("a", "09:00", "10:00", 60), visit("b", "12:00", "14:00", 60)));
        var result = agreed(day);
        assertTrue(result.lunches().isEmpty());
        // The first customer must still be reached before 10:00, so only 59 of the 90 minute wait are absorbed:
        // the technician leaves at 09:29 and is back at 13:30.
        assertEquals(241, result.paidMinutes());
        assertEquals(at("09:59"), result.arrivals().get("a"));
    }

    /**
     * Two technicians under the same rule (an hour between 10:30 and 13:30) get their own lunch times, and the order
     * moves them. The early one's job runs from 10:00 to 11:00. Lunch then drive eats at that customer at 11:00 (paid
     * time ties the end point, and the earlier lunch wins); drive then lunch cannot eat there, so it eats back at the end
     * point at 11:30. The late one's job opens at 13:30. Lunch then drive cannot eat after it in time, so it eats at the
     * start point at 10:30; drive then lunch eats at that customer from 12:30, which ties the start point on paid time
     * and wins on the earlier departure.
     */
    @Test void techniciansUnderTheSameRuleTakeLunchAtTheirOwnTimes() {
        Map<TechRoute.LunchOrder, List<String>> expected = Map.of(LUNCH_THEN_DRIVE, List.of("11:00", "10:30"), DRIVE_THEN_LUNCH, List.of("11:30", "12:30"));
        for (TechRoute.LunchOrder order : TechRoute.LunchOrder.values()) {
            TechRoute early = route("early", lunch("10:30", "13:30", 60, order), visit("x", "10:00", "10:15", 60));
            TechRoute late = route("late", lunch("10:30", "13:30", 60, order), visit("y", "13:30", "13:45", 60));
            DayPlan day = plan(30, early, late);
            var result = agreed(day);
            List<String> times = Required.value(expected.get(order));
            assertEquals(at(Required.value(times.get(0))), result.lunches().get("early"), order.name());
            assertEquals(at(Required.value(times.get(1))), result.lunches().get("late"), order.name());
            assertEquals(at("13:30"), result.arrivals().get("y"), order.name());
        }
    }

    /** The lunch takes its minutes from regular capacity, before the paid daily limit caps it. */
    @Test void lunchComesOutOfRegularCapacity() {
        TechRoute with = route("t", lunch("11:00", "13:00", 45, LUNCH_THEN_DRIVE));
        TechRoute without = route("u", null);
        assertEquals(9 * 60 - 45, SchedulingPolicy.regularCapacity(with));
        assertEquals(9 * 60, SchedulingPolicy.regularCapacity(without));
    }

    /** A repair that adds an absence over the lunch window drops that day's lunch; one clear of it keeps the lunch. */
    @Test void aRepairAbsenceOverTheWindowDropsTheLunch() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60, DRIVE_THEN_LUNCH), visit("a", "09:00", "10:00", 60)));
        DayPlan over = PlanCopies.withAbsence(day, "t", new TechRoute.Unavailable(at("12:30"), at("14:00")));
        assertNull(Required.value(over.getRoutes().getFirst()).getLunch());
        DayPlan touching = PlanCopies.withAbsence(day, "t", new TechRoute.Unavailable(at("13:00"), at("14:00")));
        assertNotNull(Required.value(touching.getRoutes().getFirst()).getLunch(), "an absence that only touches the window keeps the lunch");
        assertNotNull(Required.value(PlanCopies.copy(day).getRoutes().getFirst()).getLunch(), "a copy keeps the lunch");
    }

    /** A lunch outside the shift, over an absence, or longer than its window is refused, never dropped. */
    @Test void aLunchThatCannotBeKeptIsRefused() {
        assertThrows(IllegalArgumentException.class, () -> lunch("11:00", "11:30", 60, LUNCH_THEN_DRIVE), "longer than its window");
        assertThrows(IllegalArgumentException.class, () -> lunch("12:00", "11:00", 30, LUNCH_THEN_DRIVE), "ends before it starts");
        assertThrows(IllegalArgumentException.class, () -> new TechRoute.Lunch(at("11:00"), at("13:00"), 0, LUNCH_THEN_DRIVE), "no duration");
        TechRoute outside = route("t", lunch("07:00", "09:00", 60, LUNCH_THEN_DRIVE));
        assertThrows(IllegalArgumentException.class, () -> plan(30, outside), "before the 08:00 shift start");
        TechRoute absent = route("t", lunch("11:00", "13:00", 60, DRIVE_THEN_LUNCH));
        absent.getUnavailable().add(new TechRoute.Unavailable(at("12:00"), at("12:30")));
        assertThrows(IllegalArgumentException.class, () -> plan(30, absent), "over an absence");
    }

    /**
     * The only job opens as the shift ends, so the route breaks its rules and is scored by the relaxed walk, which puts
     * the lunch after the job, past the shift's end. Those unpaid minutes are not overtime either: counting them once
     * made overtime exceed paid time, and scoring the day ended in an exception instead of a penalty.
     */
    @Test void anUnpaidLunchAfterTheShiftIsNotOvertime() {
        DayPlan day = plan(10, route("t", lunch("11:00", "13:30", 30, LUNCH_THEN_DRIVE), visit("a", "17:00", "19:00", 60)));
        assertFalse(RouteEvaluator.evaluate(day).feasible());
        var relaxed = RouteTimeline.evaluate(day.getFacts(), Required.value(day.getRoutes().getFirst()), false);
        // Leaves at 16:50, works 17:00 to 18:00, eats until 18:30 and is back at 18:40.
        assertEquals(80, relaxed.paidMinutes(), "16:50 to 18:40 less the unpaid half hour");
        assertEquals(70, relaxed.overtimeMinutes(), "17:00 to 18:40 less the unpaid half hour");
        assertTrue(DayScoreCalculator.evaluate(day).hardPenalty() > 0, "scored as broken, not refused with an exception");
    }

    /** Both timings agree on the plan: feasible, the same arrivals, cost, buffer and lunches. */
    private static RouteEvaluator.Result agreed(DayPlan day) {
        var evaluated = RouteEvaluator.evaluate(day);
        var scored = DayScoreCalculator.evaluate(day);
        assertTrue(evaluated.feasible(), "validator feasibility");
        assertEquals(0, scored.hardPenalty(), "score feasibility");
        assertEquals(evaluated.arrivals(), scored.arrivals());
        assertEquals(evaluated.costCents(), scored.costCents());
        assertEquals(evaluated.paidMinutes(), scored.paidMinutes());
        assertEquals(evaluated.lunches(), scored.lunches());
        return evaluated;
    }

    private static TechRoute route(String id, TechRoute.@org.jspecify.annotations.Nullable Lunch lunch, PlanVisit... visits) {
        TechRoute route = new TechRoute(id, at("08:00"), at("17:00"), 540, 0, Required.value(Set.of("s")));
        route.setLunch(lunch);
        for (PlanVisit visit : visits) route.getVisits().add(visit);
        return route;
    }
    private static PlanVisit visit(String id, String opens, String closes, int minutes) {
        return new PlanVisit(id, "s", at(opens), at(closes), minutes, null, null);
    }
    private static TechRoute.Lunch lunch(String earliest, String latestEnd, int minutes, TechRoute.LunchOrder order) {
        return new TechRoute.Lunch(at(earliest), at(latestEnd), minutes, order);
    }
    private static DayPlan plan(int drive, TechRoute... routes) {
        List<PlanVisit> visits = new ArrayList<>();
        List<String> points = new ArrayList<>();
        for (TechRoute route : routes) { visits.addAll(route.getVisits()); points.add(route.getId()); }
        for (PlanVisit visit : visits) points.add(visit.getId());
        Map<String, DayPlan.RoadLeg> roads = new HashMap<>();
        for (String from : points) for (String to : points) if (!from.equals(to)) roads.put(from + ">" + to, new DayPlan.RoadLeg(drive * 60L, 1000));
        for (TechRoute route : routes) for (String from : points) roads.put(from + ">" + route.getId() + ":return", new DayPlan.RoadLeg(drive * 60L, 1000));
        return new DayPlan(Required.value(List.of(routes)), visits, roads, 30, 45, 0.67, 0, 0);
    }
    private static Instant at(String time) { return Required.value(Instant.parse("2026-09-21T" + time + ":00Z")); }
}
