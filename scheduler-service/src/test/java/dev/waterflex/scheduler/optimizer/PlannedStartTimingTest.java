package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Monetary;
import dev.waterflex.scheduler.Required;
import java.time.Instant;
import java.util.*;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;

/**
 * A route kept at its planned starts ({@link RouteEvaluator#evaluateAtPlannedStarts}) when the client's lunch order
 * changes. Every road takes 15 minutes; the shift runs 08:00 to 17:00. Job A starts at 10:30 and job B at 13:00, an hour
 * each, so the gap between them is 11:30 to 13:00: room for an hour's lunch and the drive in either order.
 */
class PlannedStartTimingTest {
    private static final TechRoute.LunchOrder LUNCH_THEN_DRIVE = TechRoute.LunchOrder.LUNCH_THEN_DRIVE, DRIVE_THEN_LUNCH = TechRoute.LunchOrder.DRIVE_THEN_LUNCH;

    /**
     * Switching the order keeps both arrivals and moves only the lunch, by the drive beside it: lunch then drive eats at
     * A from 11:30, drive then lunch drives to B first and eats from 11:45. Paid time, waiting and cost do not change.
     */
    @Test void switchingTheOrderMovesOnlyTheLunch() {
        RouteEvaluator.Result first = RouteEvaluator.evaluateAtPlannedStarts(plan(LUNCH_THEN_DRIVE, "13:00", "10:30", "13:00"));
        RouteEvaluator.Result second = RouteEvaluator.evaluateAtPlannedStarts(plan(DRIVE_THEN_LUNCH, "13:00", "10:30", "13:00"));
        assertTrue(first.feasible()); assertTrue(second.feasible());
        Map<String, Instant> planned = Required.value(Map.of("a", at("10:30"), "b", at("13:00")));
        assertEquals(planned, first.arrivals()); assertEquals(planned, second.arrivals());
        assertEquals(at("11:30"), first.lunches().get("t"));
        assertEquals(at("11:45"), second.lunches().get("t"));
        assertEquals(first.paidMinutes(), second.paidMinutes());
        assertEquals(first.waitingMinutes(), second.waitingMinutes());
        assertEquals(first.costCents(), second.costCents());
    }

    /**
     * With the lunch to end by 12:40 (start by 11:40), drive then lunch would start it at 11:45: at the planned starts no
     * place holds it, so the day does not hold as planned. Timing the day again finds a day that holds, but only by
     * moving job A's arrival: the case a host must show rather than redraw.
     */
    @Test void aLunchTheNewOrderPushesPastItsWindowLeavesTheDayNotHolding() {
        assertTrue(RouteEvaluator.evaluateAtPlannedStarts(plan(LUNCH_THEN_DRIVE, "12:40", "10:30", "13:00")).feasible());
        RouteEvaluator.Result kept = RouteEvaluator.evaluateAtPlannedStarts(plan(DRIVE_THEN_LUNCH, "12:40", "10:30", "13:00"));
        assertFalse(kept.feasible());
        assertTrue(kept.lunches().isEmpty());
        RouteEvaluator.Result timedAgain = RouteEvaluator.evaluate(plan(DRIVE_THEN_LUNCH, "12:40", "10:30", "13:00"));
        assertTrue(timedAgain.feasible());
        assertNotEquals(at("10:30"), timedAgain.arrivals().get("a"), "only a moved arrival makes room");
    }

    /**
     * Drive then lunch at a segment's first customer: the technician leaves as late as reaches a lunch that ends as the
     * job starts. A single job at 12:00 with lunch from 11:00 to 13:00: lunch 11:00 to 12:00 there, leaving at 10:45.
     */
    @Test void aLunchBeforeTheFirstJobLeavesAsLateAsItCan() {
        DayPlan plan = plan(DRIVE_THEN_LUNCH, "13:00", Required.value(List.of(new Job("a", "11:00", "13:00", "12:00"))));
        RouteEvaluator.Result result = RouteEvaluator.evaluateAtPlannedStarts(plan);
        assertTrue(result.feasible());
        assertEquals(at("11:00"), result.lunches().get("t"));
        RouteEvaluator.WorkingSegment segment = Required.value(Required.value(result.segments().get("t")).getFirst());
        assertEquals(at("10:45"), segment.departure());
        assertEquals(at("13:15"), segment.returnedAt());
        // 150 minutes out, less the unpaid hour.
        assertEquals(90, result.paidMinutes());
    }

    /**
     * Each route kept at its planned starts holds or not on its own, with the reason: a route that holds without its
     * lunch but not with it has no room for the lunch; one whose starts cannot be kept even without it is named as such.
     * The day is not feasible, but its visits are all covered, so the failure is the routes', not the day's.
     */
    @Test void eachRouteThatDoesNotHoldIsNamedWithItsReason() {
        DayPlan lunchless = plan(DRIVE_THEN_LUNCH, "12:40", "10:30", "13:00");
        RouteEvaluator.Result noRoom = RouteEvaluator.evaluateAtPlannedStarts(lunchless);
        assertFalse(noRoom.feasible());
        assertTrue(noRoom.coverageHolds());
        assertEquals(Required.value(Map.of("t", RouteEvaluator.UnheldReason.NO_ROOM_FOR_LUNCH)), noRoom.unheld());
        RouteEvaluator.Result unreachable = RouteEvaluator.evaluateAtPlannedStarts(plan(LUNCH_THEN_DRIVE, "13:00", "10:30", "11:40"));
        assertEquals(Required.value(Map.of("t", RouteEvaluator.UnheldReason.PLANNED_STARTS_NOT_KEPT)), unreachable.unheld());
        RouteEvaluator.Result holding = RouteEvaluator.evaluateAtPlannedStarts(plan(LUNCH_THEN_DRIVE, "13:00", "10:30", "13:00"));
        assertTrue(holding.unheld().isEmpty());
        // Timed again, nothing is named: the reasons belong to kept planned starts.
        assertTrue(RouteEvaluator.evaluate(lunchless).unheld().isEmpty());
    }

    /** A planned start that cannot be kept is a day that does not hold, never one quietly timed again. */
    @Test void aPlannedStartThatCannotBeKeptDoesNotHold() {
        // B at 11:40 cannot be reached from A, which ends at 11:30, after a 15-minute drive.
        assertFalse(RouteEvaluator.evaluateAtPlannedStarts(plan(LUNCH_THEN_DRIVE, "13:00", "10:30", "11:40")).feasible());
        // A at 09:30 is before its window opens at 10:00.
        assertFalse(RouteEvaluator.evaluateAtPlannedStarts(plan(LUNCH_THEN_DRIVE, "13:00", "09:30", "13:00")).feasible());
        // B at 14:30 is at its window's end, which is not inside it.
        assertFalse(RouteEvaluator.evaluateAtPlannedStarts(plan(LUNCH_THEN_DRIVE, "13:00", "10:30", "14:30")).feasible());
    }

    /** A routed visit without a planned start is incomplete data: refused, never timed or read as some other time. */
    @Test void aVisitWithoutAPlannedStartIsRefused() {
        DayPlan plan = plan(LUNCH_THEN_DRIVE, "13:00", Required.value(List.of(new Job("a", "10:00", "12:00", null))));
        var refused = assertThrows(ResponseStatusException.class, () -> RouteEvaluator.evaluateAtPlannedStarts(plan));
        assertTrue(String.valueOf(refused.getReason()).contains("planned start for a"), refused.getMessage());
    }

    /** A day with no lunch is kept at its starts with no lunch reported. */
    @Test void aDayWithoutLunchReportsNone() {
        RouteEvaluator.Result result = RouteEvaluator.evaluateAtPlannedStarts(plan(null, "13:00", "10:30", "13:00"));
        assertTrue(result.feasible());
        assertTrue(result.lunches().isEmpty());
        assertEquals(Required.value(Map.of("a", at("10:30"), "b", at("13:00"))), result.arrivals());
    }

    private record Job(String id, String windowStart, String windowEnd, @Nullable String plannedStart) { }

    /** Jobs A (window 10:00 to 12:00) and B (12:30 to 14:30) at the given starts; a lunch from 11:00 to {@code latestEnd}. */
    private static DayPlan plan(TechRoute.@Nullable LunchOrder order, String latestEnd, String a, String b) {
        return plan(order, latestEnd, Required.value(List.of(new Job("a", "10:00", "12:00", a), new Job("b", "12:30", "14:30", b))));
    }

    private static DayPlan plan(TechRoute.@Nullable LunchOrder order, String latestEnd, List<Job> jobs) {
        TechRoute route = new TechRoute("t", at("08:00"), at("17:00"), 600, 0, Required.value(Set.of("s")));
        if (order != null) route.setLunch(new TechRoute.Lunch(at("11:00"), at(latestEnd), 60, order));
        List<PlanVisit> visits = new ArrayList<>();
        Map<String, DayPlan.RoadLeg> roads = new HashMap<>();
        List<String> stops = new ArrayList<>(List.of("t"));
        for (Job job : jobs) {
            String planned = job.plannedStart();
            // The plan's facts take a visit's original technician and planned start together, so a visit without a
            // planned start has neither, as an unassigned visit does.
            visits.add(new PlanVisit(job.id(), "s", at(job.windowStart()), at(job.windowEnd()), 60, planned == null ? null : "t", planned == null ? null : at(planned)));
            stops.add(job.id());
        }
        for (String from : stops) for (String to : stops) if (!from.equals(to)) roads.put(from + ">" + (to.equals("t") ? "t:return" : to), new DayPlan.RoadLeg(900, 12000));
        route.getVisits().addAll(visits);
        return new DayPlan(Required.value(List.of(route)), visits, roads, Required.value(Set.of()), Monetary.legacy(30), Monetary.legacy(45),
                Monetary.legacy(.67), Monetary.legacy(0), 0, PlanFacts.ArrivalBuffer.NONE);
    }

    private static Instant at(String clock) { return Required.value(Instant.parse("2026-10-12T" + clock + ":00Z")); }
}
