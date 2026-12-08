package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Required;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/**
 * The unpaid lunch break in both route timings, case by case: where the lunch is taken, what it does to paid time, and
 * that the scoring timing and the independent validator report the same lunch. Every road takes {@code drive} minutes.
 */
class LunchTimingTest {
    /** The technician reaches the second customer at 10:30 and waits for its 12:00 window: the lunch fills the wait. */
    @Test void lunchAbsorbsWaitingAtACustomer() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60),
                visit("a", "09:00", "10:00", 60), visit("b", "12:00", "14:00", 60)));
        var result = agreed(day);
        assertEquals(at("11:00"), result.lunches().get("t"), "lunch at the second customer, before its job");
        assertEquals(at("09:30"), result.arrivals().get("a"));
        assertEquals(at("12:00"), result.arrivals().get("b"));
        // Leaves at 09:00 (the delay absorbs half an hour of the wait), back at 13:30, less the unpaid hour.
        assertEquals(210, result.paidMinutes());
    }

    /** The only job starts after the lunch window closes, so the lunch is taken at the start point before leaving. */
    @Test void lunchAtTheStartPointWhenTheFirstJobIsAfterTheWindow() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60), visit("a", "14:00", "15:00", 60)));
        var result = agreed(day);
        assertEquals(at("11:00"), result.lunches().get("t"));
        assertEquals(at("13:30"), Required.value(result.segments().get("t")).getFirst().departure());
        assertEquals(120, result.paidMinutes(), "a lunch before leaving is outside paid time");
    }

    /** The day's work is over before the lunch window opens: the lunch is taken back at the end point, unpaid. */
    @Test void lunchAtTheEndPointWhenTheDayEndsBeforeTheWindow() {
        DayPlan day = plan(30, route("t", lunch("12:00", "14:00", 60), visit("a", "08:30", "09:30", 60)));
        var result = agreed(day);
        assertEquals(at("12:00"), result.lunches().get("t"));
        assertEquals(120, result.paidMinutes());
    }

    /**
     * The first job ends at 10:00 and the lunch must start by 10:15: only a lunch at that customer, before the half
     * hour drive on, starts in time. A lunch at the next customer would start at 10:30.
     */
    @Test void onlyALunchBeforeTheDriveOnStartsInTime() {
        DayPlan day = plan(30, route("t", lunch("10:00", "11:15", 60),
                visit("a", "09:00", "09:30", 60), visit("b", "11:00", "12:00", 30)));
        var result = agreed(day);
        assertEquals(at("10:00"), result.lunches().get("t"));
        assertEquals(at("11:30"), result.arrivals().get("b"));
        assertEquals(180, result.paidMinutes(), "08:30 to 12:30 less the unpaid hour");
    }

    /** A four hour job across the whole lunch window leaves no room for the lunch: the route breaks a hard rule. */
    @Test void aJobThroughTheWholeWindowLeavesNoRoomForLunch() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60), visit("a", "10:00", "10:30", 240)));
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
    }

    /** A technician with no work takes the lunch at its earliest start, wherever they are. */
    @Test void aRouteWithoutVisitsReportsTheEarliestLunch() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60)));
        var result = agreed(day);
        assertEquals(Map.of("t", at("11:00")), result.lunches());
        assertEquals(0, result.paidMinutes());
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
     * Two technicians under the same rule (an hour between 10:30 and 13:30) get their own lunch times. The one whose
     * job ends at 11:00 eats at that customer at 11:00. The one whose job opens at 13:30 eats there from 12:30: paid
     * time is the same as eating at the start point at 10:30, and the earlier departure wins the tie.
     */
    @Test void techniciansUnderTheSameRuleTakeLunchAtTheirOwnTimes() {
        TechRoute early = route("early", lunch("10:30", "13:30", 60), visit("x", "10:00", "10:15", 60));
        TechRoute late = route("late", lunch("10:30", "13:30", 60), visit("y", "13:30", "13:45", 60));
        DayPlan day = plan(30, early, late);
        var result = agreed(day);
        assertEquals(at("11:00"), result.lunches().get("early"));
        assertEquals(at("12:30"), result.lunches().get("late"));
        assertEquals(at("13:30"), result.arrivals().get("y"));
        assertNotEquals(result.lunches().get("early"), result.lunches().get("late"));
    }

    /** The lunch takes its minutes from regular capacity, before the paid daily limit caps it. */
    @Test void lunchComesOutOfRegularCapacity() {
        TechRoute with = route("t", lunch("11:00", "13:00", 45));
        TechRoute without = route("u", null);
        assertEquals(9 * 60 - 45, SchedulingPolicy.regularCapacity(with));
        assertEquals(9 * 60, SchedulingPolicy.regularCapacity(without));
    }

    /** A repair that adds an absence over the lunch window drops that day's lunch; one clear of it keeps the lunch. */
    @Test void aRepairAbsenceOverTheWindowDropsTheLunch() {
        DayPlan day = plan(30, route("t", lunch("11:00", "13:00", 60), visit("a", "09:00", "10:00", 60)));
        DayPlan over = PlanCopies.withAbsence(day, "t", new TechRoute.Unavailable(at("12:30"), at("14:00")));
        assertNull(Required.value(over.getRoutes().getFirst()).getLunch());
        DayPlan touching = PlanCopies.withAbsence(day, "t", new TechRoute.Unavailable(at("13:00"), at("14:00")));
        assertNotNull(Required.value(touching.getRoutes().getFirst()).getLunch(), "an absence that only touches the window keeps the lunch");
        assertNotNull(Required.value(PlanCopies.copy(day).getRoutes().getFirst()).getLunch(), "a copy keeps the lunch");
    }

    /** A lunch outside the shift, over an absence, or longer than its window is refused, never dropped. */
    @Test void aLunchThatCannotBeKeptIsRefused() {
        assertThrows(IllegalArgumentException.class, () -> lunch("11:00", "11:30", 60), "longer than its window");
        assertThrows(IllegalArgumentException.class, () -> lunch("12:00", "11:00", 30), "ends before it starts");
        assertThrows(IllegalArgumentException.class, () -> new TechRoute.Lunch(at("11:00"), at("13:00"), 0), "no duration");
        TechRoute outside = route("t", lunch("07:00", "09:00", 60));
        assertThrows(IllegalArgumentException.class, () -> plan(30, outside), "before the 08:00 shift start");
        TechRoute absent = route("t", lunch("11:00", "13:00", 60));
        absent.getUnavailable().add(new TechRoute.Unavailable(at("12:00"), at("12:30")));
        assertThrows(IllegalArgumentException.class, () -> plan(30, absent), "over an absence");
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
    private static TechRoute.Lunch lunch(String earliest, String latestEnd, int minutes) {
        return new TechRoute.Lunch(at(earliest), at(latestEnd), minutes);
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
