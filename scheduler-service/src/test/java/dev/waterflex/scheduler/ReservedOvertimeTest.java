package dev.waterflex.scheduler;

import dev.waterflex.scheduler.BookingSnapshot.*;
import dev.waterflex.scheduler.optimizer.DayPlan;
import dev.waterflex.scheduler.optimizer.SchedulingPolicy;
import dev.waterflex.scheduler.optimizer.TechRoute;
import java.time.Instant;
import java.time.ZoneId;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.math.BigDecimal;
import java.util.HashMap;
import java.util.TreeMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ReservedOvertimeTest {
    @Test void bookingCannotTransferExistingOvertimeToNewWork() {
        var captured = Required.value(Instant.parse("2026-10-23T12:00:00Z"));
        var date = Required.value(BookingCalendar.bookingDates(captured).getFirst());
        var start = Required.value(date.atStartOfDay(ZoneOffset.UTC).toInstant().plusSeconds(14 * 3600));
        var hour = Required.value(start.plusSeconds(3600));
        var twoHours = Required.value(start.plusSeconds(7200));
        var threeHours = Required.value(start.plusSeconds(10800));
        var point = new RoadPoint(41.25, -95.93);
        var a = new Technician("a", start, hour, 180, 120, Required.value(Set.of("pinned", "old", "new")), Required.value(List.of()), point, point, 1);
        var b = new Technician("b", start, threeHours, 180, 0, Required.value(Set.of("old")), Required.value(List.of()), point, point, 1);
        var pinned = new Visit("pinned", "pinned-job", "pinned", start, twoHours, 60, point, "a", start, false);
        var old = new Visit("old", "old-job", "old", hour, threeHours, 120, point, "a", hour, false);
        var added = new Visit("new-job", "new-job", "new", hour, threeHours, 30, point, "a", hour, false);
        Map<String, DayPlan.RoadLeg> legs = new HashMap<>();
        for (String from : List.of("a", "b", "pinned", "old", "new-job", "appointment"))
            for (String to : List.of("a:return", "b:return", "pinned", "old", "new-job", "appointment"))
                legs.put(from + ">" + to, new DayPlan.RoadLeg(0, 0));
        var roads = new Roads(legs, Required.value(Set.of()));
        var rates = new Rates(30, 45, 0, 0, 0);
        var day = new Day(Required.value(Map.of("a", a, "b", b)), Required.value(Map.of("pinned", pinned, "old", old)),
                new Arrangement(Required.value(Map.of("a", List.of("pinned", "old"), "b", List.of()))), 0, roads);
        var proposal = new Arrangement(Required.value(Map.of("a", List.of("pinned", "new-job"), "b", List.of("old"))));
        var proposedFacts = Required.value(Map.of("pinned", pinned, "old", old, "new-job", added));
        var before = day.evaluate(day.baseline(), day.visits(), rates);
        var after = day.evaluate(proposal, proposedFacts, rates);
        assertTrue(before.feasible()); assertTrue(after.feasible());
        assertEquals(120, before.overtimeMinutes()); assertEquals(30, after.overtimeMinutes());
        var candidate = new BoundedBookingSearch.Candidate(new BoundedBookingSearch.Window(date, hour, threeHours), "a", proposal,
                after.overtimeMinutes() - before.overtimeMinutes(), after.costCents() - before.costCents(), Required.value(BigDecimal.ZERO), 1, 1, "REARRANGEMENT", after);
        Map<LocalDate, Day> days = new TreeMap<>();
        for (LocalDate item : BookingCalendar.bookingDates(captured)) days.put(item, item.equals(date) ? day : new Day(
                Required.value(Map.of()), Required.value(Map.of()), new Arrangement(Required.value(Map.of())), 0, roads));
        var snapshot = new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), captured, "configuration", "roads", SchedulingPolicy.Rules.defaults(), rates, days, Required.value(Set.copyOf(days.keySet())));
        var result = new BoundedBookingSearch.Result(Required.value(List.of(candidate)), Required.value(List.of()), true, 1, 60, 240, false, "COMPLETED");
        var bundle = ReservationOffers.prepare(snapshot, new BoundedBookingSearch.Request("new-job", "new", 30, 240, point),
                Required.value(Map.of(date, Map.of())), result, Required.value(captured.plusSeconds(600)), 4, () -> { });
        assertTrue(bundle.offers().isEmpty(), "Reducing existing overtime does not authorize new overtime work");
    }

    /**
     * The technician eats on arrival, and is still on the first job when the lunch could start at home. Only the held
     * job nearby leaves the lunch a place, so the day without it does not hold. That is no overtime.
     */
    @Test void aHoldThatGivesTheLunchItsOnlyPlaceCanBeConfirmed() {
        var date = Required.value(LocalDate.parse("2026-10-26"));
        var start = Required.value(Instant.parse("2026-10-26T13:00:00Z"));
        var point = new RoadPoint(41.25, -95.93);
        var lunch = new TechRoute.Lunch(minutes(start, 240), minutes(start, 360), 60, TechRoute.LunchOrder.DRIVE_THEN_LUNCH);
        var technician = new Technician("tech", start, minutes(start, 540), 540, 0, Required.value(Set.of("service")),
                Required.value(List.of()), point, point, 1, lunch);
        var first = new Visit("first", "first-job", "service", start, minutes(start, 60), 260, point, "tech", start, false);
        var held = new Visit("hold", "job", "service", minutes(start, 300), minutes(start, 420), 30, point, "tech", minutes(start, 340), true);
        Map<String, DayPlan.RoadLeg> legs = new HashMap<>();
        for (String from : List.of("tech", "first", "hold", "appointment"))
            for (String to : List.of("first", "hold", "appointment", "tech:return"))
                legs.put(from + ">" + to, new DayPlan.RoadLeg(from.equals("first") && to.equals("tech:return") ? 2400 : 600, 100));
        var day = new Day(Required.value(Map.of("tech", technician)), Required.value(Map.of("first", first, "hold", held)),
                new Arrangement(Required.value(Map.of("tech", List.of("first", "hold")))), 1, new Roads(legs, Required.value(Set.of())));
        var rates = new Rates(30, 45, 0, 0, 0);
        var without = new Arrangement(Required.value(Map.of("tech", List.of("first"))));
        assertTrue(day.evaluate(day.baseline(), day.visits(), rates).feasible());
        assertFalse(day.evaluate(without, Required.value(Map.of("first", first)), rates).feasible(), "the lunch has no place without the hold");
        var facts = new ReservationTransition.Facts("metro", start, "configuration", "roads", SchedulingPolicy.Rules.defaults(), rates,
                Required.value(Map.of(date, day)), Required.value(Map.of(date, Map.of("hold", new ReservationState.Hold("job", "offer", minutes(start, 10), false)))));
        var routing = mock(SnapshotRouting.class, invocation -> {
            assertEquals("arrangements", invocation.getMethod().getName());
            return day;
        });
        var confirmed = Required.value(new ReservationTransition(routing).prepare(facts, "job", new ReservationTransition.Confirmation("hold", "appointment")).get(date));
        assertEquals(List.of("first", "appointment"), confirmed.day().baseline().routes().get("tech"));
        assertEquals(minutes(start, 340), confirmed.validation().arrivals().get("appointment"), "the lunch comes first");
        assertEquals(0, confirmed.validation().overtimeMinutes());
    }

    private static Instant minutes(Instant from, int minutes) { return Required.value(from.plusSeconds(minutes * 60L)); }

    @Test void oldAuthorizationCannotOverrideZeroOvertimePolicy() {
        for (boolean authorized : List.of(false, true)) for (int limit : List.of(10, 60)) {
            var date = Required.value(LocalDate.parse("2026-10-26"));
            var start = Required.value(Instant.parse("2026-10-26T14:00:00Z"));
            var end = Required.value(start.plusSeconds(7200));
            var point = new RoadPoint(41.25, -95.93);
            var technician = new Technician("tech", start, end, 180, limit, Required.value(Set.of("service")),
                    Required.value(List.of()), point, point, 1);
            var visit = new Visit("hold", "job", "service", end, Required.value(end.plusSeconds(7200)), 30, point, "tech", end, true);
            var roads = new Roads(Required.value(Map.of("tech>hold", new DayPlan.RoadLeg(60, 100),
                    "hold>tech:return", new DayPlan.RoadLeg(60, 100), "tech>appointment", new DayPlan.RoadLeg(60, 100),
                    "appointment>tech:return", new DayPlan.RoadLeg(60, 100))), Required.value(Set.of()));
            var day = new Day(Required.value(Map.of("tech", technician)), Required.value(Map.of("hold", visit)),
                    new Arrangement(Required.value(Map.of("tech", List.of("hold")))), 1, roads);
            var hold = new ReservationState.Hold("job", "offer", Required.value(start.plusSeconds(600)), authorized);
            var policy = SchedulingPolicy.Rules.defaults();
            assertFalse(policy.authorizeOvertime(0, 0, 120, true), "Demand has fallen below the booking authorization threshold");
            var facts = new ReservationTransition.Facts("metro", start, "configuration", "roads", policy,
                    new Rates(30, 45, 0, 0, 0), Required.value(Map.of(date, day)), Required.value(Map.of(date, Map.of("hold", hold))));
            var routing = mock(SnapshotRouting.class, invocation -> {
                assertEquals("arrangements", invocation.getMethod().getName());
                return day;
            });
            var transition = new ReservationTransition(routing);
            assertThrows(ResponseStatusException.class,
                    () -> transition.prepare(facts, "job", new ReservationTransition.Confirmation("hold", "appointment")));
        }
    }
}
