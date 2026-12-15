package dev.waterflex.scheduler;

import dev.waterflex.scheduler.BookingSnapshot.*;
import dev.waterflex.scheduler.optimizer.DayPlan;
import dev.waterflex.scheduler.optimizer.SchedulingPolicy;
import dev.waterflex.scheduler.optimizer.TechRoute;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.ZoneId;
import java.time.LocalDate;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class BoundedBookingSearchTest {
    // Keep two-hour fixtures as mixed/historical promise coverage. New-policy fields are tested separately.
    private static BoundedBookingSearch historicalSearch(BookingSnapshot snapshot, BoundedBookingSearch.Request request,
            BoundedBookingSearch.Limits limits, Runnable checkpoint) {
        assertEquals(120, request.windowMinutes(), "Historical fixtures use two-hour windows");
        return new BoundedBookingSearch(snapshot, request, limits, checkpoint);
    }
    @Test void immutableInsertionOverlayAndAffectedRouteMetricsMatchFullRecomputation() {
        for (boolean hold : List.of(false, true)) {
            Day day = Required.value(fixture(30, hold, true, 60).days().get(DAY));
            var evaluation = new BookingEvaluation(day, RATES, "new-service", () -> { });
            for (String technician : List.of("a", "b")) for (int delay : List.of(0, 20, 50)) {
                Instant start = Required.value(START.plusSeconds(delay * 60L));
                var visit = new Visit("new", "new", "new-service", start, END, 20, POINT, Required.value(technician), start, false);
                var facts = new InsertionFacts(day, visit);
                Map<String, Visit> copied = new HashMap<>(day.visits()); copied.put(visit.id(), visit);
                assertEquals(copied, facts); assertEquals(copied.hashCode(), facts.hashCode());
                assertThrows(UnsupportedOperationException.class, () -> facts.put("other", visit));
                assertThrows(UnsupportedOperationException.class, () -> facts.entrySet().iterator().next().setValue(visit));
                assertThrows(BookingSnapshot.Incomplete.class, () -> new InsertionFacts(day, Required.value(day.visits().get("old"))));
                var reassigned = new Arrangement(Required.value(Map.of("a", List.of(), "b", List.of("old"))));
                for (Arrangement parent : List.of(day.baseline(), reassigned))
                  for (int position = 0; position <= Required.value(parent.routes().get(technician)).size(); position++) {
                    var arrangement = parent.insert(Required.value(technician), visit.id(), position);
                    for (boolean confirmed : List.of(false, true)) {
                        var full = dev.waterflex.scheduler.optimizer.RouteEvaluator.evaluate(day.plan(arrangement, copied, RATES, confirmed));
                        assertEquals(full, evaluation.evaluate(arrangement, facts, confirmed));
                        assertEquals(new BookingEvaluation.Metrics(full.feasible(), full.costCents(), full.overtimeMinutes(), full.bufferSeconds()), evaluation.metrics(arrangement, facts, confirmed));
                        if (confirmed && full.feasible()) assertEquals(SchedulingPolicy.measure(day.plan(arrangement, copied, RATES, true)).fairness().variance(),
                                evaluation.fairness(arrangement, facts));
                    }
                }
                var missing = new Arrangement(Required.value(Map.of("a", List.of(), "b", List.of()))).insert("a", visit.id(), 0);
                assertThrows(BookingSnapshot.Incomplete.class, () -> evaluation.metrics(missing, facts, false));
            }
        }
    }

    @Test void structuralInsertionPreservesImmutableCoverageEqualityAndHashing() {
        var original = new Arrangement(Required.value(Map.of("a", List.of("one"), "b", List.of("two"))));
        var first = original.insert("a", "three", 0);
        var second = first.insert("b", "four", 1);
        var rebuilt = new Arrangement(second.routes());
        assertEquals(rebuilt, second); assertEquals(rebuilt.hashCode(), second.hashCode());
        assertEquals(rebuilt.signature(), second.signature());
        assertEquals(List.of("one"), original.routes().get("a"));
        assertEquals(List.of("two"), first.routes().get("b"));
        assertThrows(IllegalArgumentException.class, () -> second.insert("a", "four", 0));
        assertThrows(IllegalArgumentException.class, () -> second.insert("a", "one", 0));
        assertThrows(UnsupportedOperationException.class, () -> Required.value(second.routes().get("b")).add("five"));
        assertThrows(UnsupportedOperationException.class, () -> second.routes().put("c", List.of()));
    }

    @Test void sharedNeighborhoodsRemainWindowIndependentAndPreserveIndependentValidation() {
        var original = fixture(60, false, true, 0);
        var oldDay = Required.value(original.days().get(DAY));
        Map<String, Technician> technicians = new HashMap<>();
        oldDay.technicians().forEach((id, tech) -> technicians.put(id, new Technician(tech.id(), tech.shiftStart(),
                Required.value(START.plusSeconds(21600)), 360, 0, tech.services(), tech.absences(), tech.departure(), tech.returnTo(), tech.scheduleVersion())));
        var day = new Day(technicians, oldDay.visits(), oldDay.baseline(), oldDay.reservationVersion(), oldDay.roads());
        Map<LocalDate, Day> days = new HashMap<>(original.days()); days.put(DAY, day);
        var snapshot = new BookingSnapshot(original.metroId(), original.zone(), original.capturedAt(), original.configurationFingerprint(), original.routingIdentity(), original.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
        var request = new BoundedBookingSearch.Request("new", "new-service", 30, 120, POINT);
        var search = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { });
        var first = search.search(true);
        assertTrue(first.distinctRegularWindows() > 2);
        var reverse = new ArrayList<>(search.windows()); Collections.reverse(reverse);
        var second = search.search(reverse, true);
        assertEquals(new HashSet<>(first.candidates()), new HashSet<>(second.candidates()));
        for (var candidate : first.candidates()) {
            Map<String, Visit> facts = new HashMap<>(day.visits());
            facts.put("new", new Visit("new", "new", "new-service", candidate.window().start(), candidate.window().end(), 30,
                    POINT, candidate.technicianId(), candidate.window().start(), false));
            assertEquals(day.evaluate(candidate.arrangement(), facts, RATES), candidate.validation());
        }
    }

    @Test void reusedInsertionStillCompletesScarcityNeighborhoodAndFindsRelocation() {
        var snapshot = fixture(60, false, true, 0);
        var request = new BoundedBookingSearch.Request("new", "new-service", 60, 120, POINT);
        var insertion = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).search(false);
        var refined = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).refine(insertion);
        var full = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).search(true);
        assertTrue(refined.complete());
        assertEquals(full.candidates(), refined.candidates());
        assertEquals(full.confirmedRegularMinutes(), refined.confirmedRegularMinutes());
        assertEquals(full.regularCapacityMinutes(), refined.regularCapacityMinutes());
        var combined = BookingSearchPipeline.combine(insertion, refined, snapshot.policy());
        assertEquals(full.coverage().stream().mapToInt(item -> item.candidateEvaluations()).sum(),
                combined.coverage().stream().mapToInt(item -> item.candidateEvaluations()).sum());
        assertEquals("REARRANGEMENT", Required.value(BoundedBookingSearch.choose(refined.candidates(), snapshot.policy())).source());
    }

    @Test void interruptedScarcityRefinementNeverAuthorizesOvertime() {
        var snapshot = fixture(106, false, false, 60);
        var request = new BoundedBookingSearch.Request("new", "new-service", 13, 120, POINT);
        var insertion = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).search(false);
        var refined = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(),
                () -> { throw new BoundedBookingSearch.RefinementLimit(); }).refine(insertion);
        var combined = BookingSearchPipeline.combine(insertion, refined, snapshot.policy());
        assertEquals("REFINEMENT_TIME_LIMIT", combined.stopReason());
        assertFalse(combined.complete());
        assertFalse(combined.overtimeAuthorized());
        assertEquals(insertion.candidates(), combined.candidates());
    }

    @Test void optionalRefinementTimeoutKeepsCompletedRegularChoicesWithoutUnlockingOvertime() {
        var snapshot = fixture(30, false, false, 60);
        var search = historicalSearch(snapshot, new BoundedBookingSearch.Request("new", "new-service", 20, 120, POINT),
                BoundedBookingSearch.Limits.defaults(), () -> { });
        var one = Required.value(search.search(false).candidates().getFirst());
        List<BoundedBookingSearch.Candidate> candidates = new ArrayList<>();
        for (int index = 0; index < 3; index++) {
            var window = new BoundedBookingSearch.Window(DAY, Required.value(START.plusSeconds(index * 7200L)), Required.value(END.plusSeconds(index * 7200L)));
            candidates.add(new BoundedBookingSearch.Candidate(window, one.technicianId(), one.arrangement(), 0, one.costDeltaCents(),
                    one.fairnessDelta(), one.changedAssignments(), one.insertionPosition(), one.source(), one.validation()));
        }
        var insertion = new BoundedBookingSearch.Result(candidates, Required.value(List.of()), true, 3, 108, 120, false, "COMPLETED");
        var timedOut = new BoundedBookingSearch.Result(Required.value(List.of()), Required.value(List.of()), false, 0, 0, 0, false, "DEADLINE");
        var combined = BookingSearchPipeline.combine(insertion, timedOut, snapshot.policy());
        assertEquals(candidates, combined.candidates());
        assertFalse(combined.complete());
        assertEquals(3, combined.distinctRegularWindows());
        assertEquals(108, combined.confirmedRegularMinutes());
        assertFalse(combined.overtimeAuthorized());
    }

    @Test void cachedRoutesMatchFullEvaluationAcrossReassignmentUndoAndChangedPromises() {
        for (boolean hold : List.of(false, true)) {
            Day day = Required.value(fixture(30, hold, true, 60).days().get(DAY));
            var evaluation = new BookingEvaluation(day, RATES, "new-service", () -> { });
            for (int repetition = 0; repetition < 3; repetition++) for (String assigned : List.of("a", "b"))
                for (String inserted : List.of("a", "b")) for (boolean reversed : List.of(false, true)) {
                    Map<String, Visit> facts = new HashMap<>(day.visits());
                    // Reusing an ID with a changed promise must not reuse its old route metrics.
                    Instant start = Required.value(START.plusSeconds(repetition * 1200L));
                    facts.put("new", new Visit("new", "new", "new-service", start, END, 20, POINT, Required.value(inserted), start, false));
                    Map<String, List<String>> routes = new TreeMap<>(); routes.put("a", new ArrayList<>()); routes.put("b", new ArrayList<>());
                    Required.value(routes.get(assigned)).add("old"); Required.value(routes.get(inserted)).add("new");
                    if (reversed) routes.values().forEach(Collections::reverse);
                    var arrangement = new Arrangement(routes);
                    for (boolean confirmedOnly : List.of(false, true)) {
                        var full = dev.waterflex.scheduler.optimizer.RouteEvaluator.evaluate(day.plan(arrangement, facts, RATES, confirmedOnly));
                        if (confirmedOnly && full.feasible()) assertEquals(SchedulingPolicy.measure(day.plan(arrangement, facts, RATES, true)).fairness().variance(),
                                evaluation.fairness(arrangement, facts));
                        assertEquals(full, evaluation.evaluate(arrangement, facts, confirmedOnly));
                        assertEquals(new BookingEvaluation.Metrics(full.feasible(), full.costCents(), full.overtimeMinutes(), full.bufferSeconds()),
                                evaluation.metrics(arrangement, facts, confirmedOnly));
                        long evaluated = evaluation.evaluations();
                        assertEquals(full, evaluation.evaluate(arrangement, facts, confirmedOnly));
                        assertEquals(evaluated, evaluation.evaluations(), "Repeated arrangement must reuse immutable metrics");
                    }
                }
            assertTrue(evaluation.hits() > evaluation.evaluations());
            assertEquals(day.evaluate(day.baseline(), day.visits(), RATES), evaluation.evaluate(day.baseline(), day.visits(), false));
        }
    }

    private static final Instant CAPTURED = Required.value(Instant.parse("2026-10-25T17:00:00Z"));
    private static final LocalDate DAY = Required.value(LocalDate.parse("2026-10-26"));
    private static final Instant START = Required.value(Instant.parse("2026-10-26T14:00:00Z"));
    private static final Instant END = Required.value(START.plusSeconds(7200));
    private static final RoadPoint POINT = new RoadPoint(41.25, -95.93);
    private static final Rates RATES = new Rates(30, 45, 0, 0, 0);

    @Test void relocationFindsRegularCapacityThatInsertionMissesWithoutChangingPromises() {
        BookingSnapshot snapshot = fixture(60, false, true, 0);
        var request = new BoundedBookingSearch.Request("new", "new-service", 60, 120, POINT);
        var search = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { });
        var insertion = search.search(false);
        assertTrue(insertion.candidates().isEmpty());
        assertTrue(insertion.complete());
        assertFalse(insertion.overtimeAuthorized());
        var result = search.search(true);
        assertTrue(result.complete());
        assertEquals(1, result.distinctRegularWindows());
        var candidate = Required.value(BoundedBookingSearch.choose(result.candidates(), snapshot.policy()));
        assertEquals("REARRANGEMENT", candidate.source());
        assertEquals(List.of("old"), candidate.arrangement().routes().get("b"));
        assertEquals(List.of("new"), candidate.arrangement().routes().get("a"));
        assertEquals(1, candidate.changedAssignments());
        assertEquals(0, candidate.overtimeDelta());
        assertTrue(candidate.validation().feasible());
        assertEquals(List.of("old"), Required.value(snapshot.days().get(DAY)).baseline().routes().get("a"));
        assertEquals(START, Required.value(Required.value(snapshot.days().get(DAY)).visits().get("old")).windowStart());
    }

    @Test void confirmedDemandNeverAuthorizesOvertimeAndHoldsNeverCountAsDemand() {
        for (boolean reservation : List.of(false, true)) {
            BookingSnapshot snapshot = fixture(106, reservation, false, 60);
            var search = historicalSearch(snapshot, new BoundedBookingSearch.Request("new", "new-service", 13, 120, POINT),
                    BoundedBookingSearch.Limits.defaults(), () -> { });
            assertFalse(search.search(false).overtimeAuthorized());
            var result = search.search(true);
            assertTrue(result.complete());
            assertEquals(0, result.distinctRegularWindows());
            assertEquals(reservation ? 0 : 108, result.confirmedRegularMinutes());
            assertEquals(120, result.regularCapacityMinutes());
            assertFalse(result.overtimeAuthorized());
            assertTrue(result.candidates().isEmpty());
        }
    }

    @Test void existingOvertimeDoesNotExcludeAZeroAddedOvertimeBooking() {
        var original = fixture(130, false, true, 60);
        var before = Required.value(original.days().get(DAY));
        Map<String, Technician> technicians = new HashMap<>(before.technicians());
        var idle = Required.value(technicians.get("b"));
        technicians.put("b", new Technician(idle.id(), idle.shiftStart(), idle.shiftEnd(), idle.maxDailyMinutes(), idle.maxOvertimeMinutes(),
                Required.value(Set.of("old-service", "new-service")), idle.absences(), idle.departure(), idle.returnTo(), idle.scheduleVersion()));
        var day = new Day(technicians, before.visits(), before.baseline(), before.reservationVersion(), before.roads());
        Map<LocalDate, Day> days = new HashMap<>(original.days()); days.put(DAY, day);
        var snapshot = new BookingSnapshot(original.metroId(), original.zone(), original.capturedAt(), original.configurationFingerprint(), original.routingIdentity(), original.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
        long existingOvertime = day.evaluate(day.baseline(), day.visits(), RATES).overtimeMinutes();
        assertTrue(existingOvertime > 0);
        var result = historicalSearch(snapshot, new BoundedBookingSearch.Request("new", "new-service", 10, 120, POINT),
                BoundedBookingSearch.Limits.defaults(), () -> { }).search(true);
        assertTrue(result.complete()); assertFalse(result.overtimeAuthorized());
        var chosen = Required.value(BoundedBookingSearch.choose(result.candidates(), snapshot.policy()));
        assertEquals("b", chosen.technicianId()); assertEquals(0, chosen.overtimeDelta());
        assertEquals(existingOvertime, chosen.validation().overtimeMinutes());
    }

    @Test void pairSwapFindsRegularCapacityWhenNeitherSingleRelocationFits() {
        var original = fixture(90, false, true, 0);
        var before = Required.value(original.days().get(DAY));
        Map<String, Visit> visits = new HashMap<>(before.visits());
        visits.put("other", new Visit("other", "other-job", "old-service", START, END, 60, POINT, "b", START, false));
        Map<String, DayPlan.RoadLeg> legs = new HashMap<>();
        for (String from : List.of("a", "b", "old", "other", "new")) for (String to : List.of("old", "other", "new", "a:return", "b:return"))
            legs.put(from + ">" + to, new DayPlan.RoadLeg(60, 100));
        var baseline = new Arrangement(Required.value(Map.of("a", List.of("old"), "b", List.of("other"))));
        var day = new Day(before.technicians(), visits, baseline, before.reservationVersion(), new Roads(legs, Required.value(Set.of())));
        for (String target : List.of("a", "b")) {
            var both = new Arrangement(Required.value(Map.of("a", target.equals("a") ? List.of("old", "other") : List.of(),
                    "b", target.equals("b") ? List.of("old", "other") : List.of())));
            assertFalse(day.evaluate(both, visits, RATES).feasible(), "An intermediate single relocation exceeds the shift");
        }
        Map<LocalDate, Day> days = new HashMap<>(original.days()); days.put(DAY, day);
        var snapshot = new BookingSnapshot(original.metroId(), original.zone(), original.capturedAt(), original.configurationFingerprint(), original.routingIdentity(), original.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
        var search = historicalSearch(snapshot, new BoundedBookingSearch.Request("new", "new-service", 50, 120, POINT),
                BoundedBookingSearch.Limits.defaults(), () -> { });
        assertTrue(search.search(false).candidates().isEmpty());
        var chosen = Required.value(BoundedBookingSearch.choose(search.search(true).candidates(), snapshot.policy()));
        assertEquals("REARRANGEMENT", chosen.source()); assertEquals(2, chosen.changedAssignments());
        assertEquals(List.of("old"), chosen.arrangement().routes().get("b"));
        assertTrue(Required.value(chosen.arrangement().routes().get("a")).containsAll(List.of("other", "new")));
        assertEquals(0, chosen.overtimeDelta()); assertTrue(chosen.validation().feasible());
    }

    @Test void missingRoadAndDeadlineCannotEstablishScarcity() {
        BookingSnapshot snapshot = fixture(106, false, false, 60);
        var request = new BoundedBookingSearch.Request("new", "new-service", 13, 120, POINT);
        var expired = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { throw new SearchDeadline.Expired(); }).search(true);
        assertFalse(expired.complete());
        assertFalse(expired.overtimeAuthorized());
        assertEquals("DEADLINE", expired.stopReason());
        Map<LocalDate, Day> days = new HashMap<>(snapshot.days());
        Day day = Required.value(days.get(DAY));
        Map<String, DayPlan.RoadLeg> legs = new HashMap<>(day.roads().legs());
        legs.remove("a>new");
        days.put(DAY, new Day(day.technicians(), day.visits(), day.baseline(), 0, new Roads(legs, Required.value(Set.of()))));
        BookingSnapshot incomplete = new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), CAPTURED, "configuration", "roads", snapshot.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
        assertThrows(BookingSnapshot.Incomplete.class, () -> historicalSearch(incomplete, request,
                BoundedBookingSearch.Limits.defaults(), () -> { }).search(true));
        assertThrows(BookingSnapshot.Incomplete.class, () -> historicalSearch(snapshot, request,
                BoundedBookingSearch.Limits.defaults(), () -> { }).search(Required.value(List.of()), true));
    }

    @Test void aWindowWhoseOwnWorkFinishedStaysCompleteWhenTheDeadlineStopsTheOthers() {
        // A four-hour shift holds three two-hour windows, so a deadline can fall between them.
        BookingSnapshot base = fixture(30, false, true, 60);
        Day day = Required.value(base.days().get(DAY));
        Map<String, Technician> technicians = new HashMap<>(day.technicians());
        Technician a = Required.value(technicians.get("a"));
        technicians.put("a", new Technician("a", START, Required.value(START.plusSeconds(4 * 3600)), 300, a.maxOvertimeMinutes(),
                a.services(), a.absences(), POINT, POINT, 1));
        Map<LocalDate, Day> days = new HashMap<>(base.days());
        days.put(DAY, new Day(technicians, day.visits(), day.baseline(), 1, day.roads()));
        BookingSnapshot snapshot = new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), CAPTURED, "configuration", "roads", base.policy(), RATES, days, base.horizon());
        var request = new BoundedBookingSearch.Request("new", "new-service", 13, 120, POINT);
        assertTrue(historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).windows().size() > 1);
        for (boolean refinement : new boolean[] {false, true}) {
            boolean mixed = false, finished = false;
            for (int allowed = 0; allowed < 2000 && !finished; allowed++) {
                int[] calls = {0};
                int limit = allowed;
                var result = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(),
                        () -> { if (calls[0]++ >= limit) throw new SearchDeadline.Expired(); }).search(refinement);
                for (var item : result.coverage()) {
                    if (result.complete()) assertTrue(item.complete(), "a complete pass finished every window");
                    if (item.complete()) assertNotEquals("DEADLINE", item.stopReason(), "a finished window names how it finished");
                    else assertEquals("DEADLINE", item.stopReason());
                }
                long done = result.coverage().stream().filter(item -> item.complete()).count();
                if (!result.complete() && done > 0 && done < result.coverage().size()) mixed = true;
                finished = result.complete();
            }
            assertTrue(finished, "the pass finishes given enough time");
            assertTrue(mixed, "some deadline stopped the pass with some windows finished and others not (refinement " + refinement + ")");
        }
    }

    @Test void pendingReassignmentDoesNotChangeConfirmedDemandBeforeCustomerConfirmation() {
        BookingSnapshot original = fixture(106, false, true, 60);
        Day before = Required.value(original.days().get(DAY));
        Map<String, List<String>> routes = new TreeMap<>();
        routes.put("a", Required.value(List.of())); routes.put("b", Required.value(List.of("old")));
        Map<LocalDate, Day> days = new TreeMap<>(original.days());
        days.put(DAY, new Day(before.technicians(), before.visits(), new Arrangement(routes), before.reservationVersion(), before.roads()));
        var snapshot = new BookingSnapshot(original.metroId(), original.zone(), original.capturedAt(), original.configurationFingerprint(), original.routingIdentity(), original.policy(), original.rates(), days, Required.value(Set.copyOf(days.keySet())));
        var result = historicalSearch(snapshot, new BoundedBookingSearch.Request("new", "new-service", 13, 120, POINT),
                BoundedBookingSearch.Limits.defaults(), () -> { }).search(true);
        assertTrue(result.complete());
        assertEquals(108, result.confirmedRegularMinutes());
        assertEquals(120, result.regularCapacityMinutes());
        assertEquals(List.of("old"), before.actualArrangement().routes().get("a"));
    }

    @Test void bookingCostPrecedesFairnessIncludingNonpositiveCosts() {
        BookingSnapshot snapshot = fixture(30, false, false, 60);
        var search = historicalSearch(snapshot, new BoundedBookingSearch.Request("new", "new-service", 20, 120, POINT),
                BoundedBookingSearch.Limits.defaults(), () -> { });
        var base = Required.value(search.search(true).candidates().getFirst());
        var reference = candidate(base, 100, "0.2");
        var allowed = candidate(base, 102, "0.1");
        var expensive = candidate(base, 103, "0");
        assertEquals(reference, BoundedBookingSearch.choose(Required.value(List.<BoundedBookingSearch.Candidate>of(reference, allowed, expensive)), snapshot.policy()));
        for (long cost : List.of(0L, -100L)) {
            var nonpositive = candidate(base, cost, "0.2");
            assertEquals(nonpositive, BoundedBookingSearch.choose(Required.value(List.<BoundedBookingSearch.Candidate>of(nonpositive, candidate(base, cost + 1, "0"))), snapshot.policy()));
        }
    }

    @Test void snapshotAndArrangementCopiesCannotBeMutatedAndMissingRatesFail() {
        var source = new ArrayList<>(List.of("old"));
        var arrangement = new Arrangement(Required.value(Map.<String, List<String>>of("a", source)));
        source.clear();
        assertEquals(List.of("old"), arrangement.routes().get("a"));
        assertThrows(UnsupportedOperationException.class, () -> Required.value(arrangement.routes().get("a")).clear());
        assertThrows(RuntimeException.class, () -> Rates.read(Required.value(Map.of())));
        assertThrows(BookingSnapshot.Incomplete.class, () -> new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), CAPTURED, "configuration", "roads",
                SchedulingPolicy.Rules.defaults(), RATES, Required.value(Map.of()), Required.value(Set.of(DAY))));
    }

    @Test void duplicateTechnicianChoicesCountOnceAndIdleEligibleCapacityImprovesFairness() {
        BookingSnapshot original = fixture(60, false, true, 0);
        Day day = Required.value(original.days().get(DAY));
        Map<String, Technician> technicians = new HashMap<>(day.technicians());
        technicians.put("b", new Technician("b", START, END, 120, 0, Required.value(Set.of("old-service", "new-service")),
                Required.value(List.of()), POINT, POINT, 2));
        Map<LocalDate, Day> days = new HashMap<>(original.days());
        Map<String, DayPlan.RoadLeg> zeroRoads = new HashMap<>();
        day.roads().legs().keySet().forEach(key -> zeroRoads.put(key, new DayPlan.RoadLeg(0, 0)));
        days.put(DAY, new Day(technicians, day.visits(), day.baseline(), 1, new Roads(zeroRoads, Required.value(Set.of()))));
        var snapshot = new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), CAPTURED, "configuration", "roads", original.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
        var search = historicalSearch(snapshot, new BoundedBookingSearch.Request("new", "new-service", 20, 120, POINT),
                BoundedBookingSearch.Limits.defaults(), () -> { });
        assertEquals(1, search.windows().size());
        var result = search.search(true);
        assertEquals(1, result.distinctRegularWindows());
        assertEquals(240, result.regularCapacityMinutes());
        assertEquals(60, result.confirmedRegularMinutes());
        var chosen = Required.value(BoundedBookingSearch.choose(result.candidates(), snapshot.policy()));
        assertEquals("a", chosen.technicianId(), "Equivalent balanced arrangements use stable technician identifiers");
        assertEquals(List.of("old"), chosen.arrangement().routes().get("b"));
        assertTrue(chosen.fairnessDelta().signum() < 0);
    }

    @Test void boundedRelocationMatchesExactAssignmentAndOrderOracleOnTinyCase() {
        BookingSnapshot snapshot = fixture(60, false, true, 0);
        Day day = Required.value(snapshot.days().get(DAY));
        var request = new BoundedBookingSearch.Request("new", "new-service", 60, 120, POINT);
        var found = historicalSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).search(true);
        var chosen = Required.value(BoundedBookingSearch.choose(found.candidates(), snapshot.policy()));
        Map<String, Visit> facts = new HashMap<>(day.visits());
        facts.put("new", new Visit("new", "new", "new-service", START, END, 60, POINT, "a", START, false));
        long bestCost = Long.MAX_VALUE;
        int feasible = 0;
        for (String oldTech : List.of("a", "b")) for (String newTech : List.of("a", "b")) for (boolean reversed : List.of(false, true)) {
            Map<String, List<String>> routes = new HashMap<>();
            routes.put("a", new ArrayList<>()); routes.put("b", new ArrayList<>());
            Required.value(routes.get(oldTech)).add("old");
            Required.value(routes.get(newTech)).add(reversed ? 0 : Required.value(routes.get(newTech)).size(), "new");
            var evaluation = day.evaluate(new Arrangement(routes), facts, RATES);
            if (evaluation.feasible()) { feasible++; bestCost = Math.min(bestCost, evaluation.costCents()); }
        }
        assertTrue(feasible > 0);
        assertEquals(bestCost, chosen.validation().costCents());
    }

    @Test void everyWindowHasTheClientsLengthFromOneToEightHours() {
        BookingSnapshot original = fixture(60, false, false, 0);
        Day day = Required.value(original.days().get(DAY));
        Map<String, Technician> technicians = new HashMap<>();
        technicians.put("a", new Technician("a", START, Required.value(START.plusSeconds(8 * 3600)), 480, 0,
                Required.value(Set.of("old-service", "new-service")), Required.value(List.of()), POINT, POINT, 1));
        Map<LocalDate, Day> days = new HashMap<>(original.days());
        days.put(DAY, new Day(technicians, day.visits(), day.baseline(), 1, day.roads()));
        var snapshot = new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), CAPTURED, "configuration", "roads", original.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
        for (int hours = 1; hours <= 8; hours++) {
            var request = new BoundedBookingSearch.Request("new", "new-service", 30, hours * 60, POINT);
            var windows = new BoundedBookingSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).windows();
            assertEquals(9 - hours, windows.size(), "An eight-hour shift holds one window per starting hour that fits");
            for (var window : windows) {
                assertEquals(hours * 3600L, window.end().getEpochSecond() - window.start().getEpochSecond());
                assertEquals(0, (window.start().getEpochSecond() - START.getEpochSecond()) % 3600, "Windows start on the hour");
            }
        }
        for (int minutes : List.of(-60, 0, 30, 90, 540))
            assertThrows(IllegalArgumentException.class, () -> new BoundedBookingSearch.Request("new", "new-service", 30, minutes, POINT));
    }

    /**
     * Windows follow the metro's own clock. A Pacific shift from 3 to 11 p.m. ends at 1 a.m. Central, so reading it on a
     * Central clock would cut it at Central midnight and lose the last window; on the Pacific clock it keeps all seven.
     */
    @Test void windowsFollowTheMetrosOwnClock() {
        ZoneId pacific = Required.value(ZoneId.of("America/Los_Angeles"));
        Instant start = ScheduleCutoff.localMinute(DAY, 15 * 60, false, pacific), end = ScheduleCutoff.localMinute(DAY, 23 * 60, true, pacific);
        BookingSnapshot original = fixture(60, false, false, 0);
        Day day = Required.value(original.days().get(DAY));
        Map<String, Technician> technicians = new HashMap<>();
        technicians.put("a", new Technician("a", start, end, 480, 0,
                Required.value(Set.of("old-service", "new-service")), Required.value(List.of()), POINT, POINT, 1));
        Map<LocalDate, Day> days = new HashMap<>(original.days());
        days.put(DAY, new Day(technicians, Required.value(Map.of()), new Arrangement(Required.value(Map.of("a", Required.value(List.<String>of())))), 1, day.roads()));
        var request = new BoundedBookingSearch.Request("new", "new-service", 30, 120, POINT);
        for (ZoneId zone : List.of(pacific, Required.value(ZoneId.of("America/Chicago")))) {
            var snapshot = new BookingSnapshot("metro", Required.value(zone), CAPTURED, "configuration", "roads", original.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
            var windows = new BoundedBookingSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).windows();
            if (zone.equals(pacific)) {
                assertEquals(7, windows.size(), "3 to 11 p.m. holds a two-hour window starting each hour from 3 to 9 p.m.");
                assertEquals(start, Required.value(windows.getFirst()).start());
                assertEquals(end, Required.value(windows.getLast()).end());
            } else assertEquals(6, windows.size(), "Read on a Central clock the shift stops at Central midnight");
        }
    }

    /**
     * Technician a works eight hours with an hour's unpaid lunch between hours three and five. No offer may leave the
     * lunch without room: every candidate's own validation places the lunch inside its window, clear of both jobs, and
     * the lunch takes away windows that the same day offers without it.
     */
    @Test void noOfferBreaksTheTechniciansLunch() {
        for (TechRoute.LunchOrder order : TechRoute.LunchOrder.values()) noOfferBreaksTheTechniciansLunch(order);
    }
    private static void noOfferBreaksTheTechniciansLunch(TechRoute.LunchOrder order) {
        Instant lunchFrom = Required.value(START.plusSeconds(3 * 3600)), lunchTo = Required.value(START.plusSeconds(5 * 3600));
        Map<Boolean, Set<Instant>> offered = new HashMap<>();
        for (boolean withLunch : List.of(false, true)) {
            BookingSnapshot original = fixture(60, false, false, 0);
            Day day = Required.value(original.days().get(DAY));
            TechRoute.@org.jspecify.annotations.Nullable Lunch lunch = withLunch ? new TechRoute.Lunch(lunchFrom, lunchTo, 60, order) : null;
            Map<String, Technician> technicians = new HashMap<>();
            technicians.put("a", new Technician("a", START, Required.value(START.plusSeconds(8 * 3600)), 480, 0,
                    Required.value(Set.of("old-service", "new-service")), Required.value(List.of()), POINT, POINT, 1, lunch));
            Map<LocalDate, Day> days = new HashMap<>(original.days());
            days.put(DAY, new Day(technicians, day.visits(), day.baseline(), 1, day.roads()));
            var snapshot = new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), CAPTURED, "configuration", "roads", original.policy(), RATES, days, Required.value(Set.copyOf(days.keySet())));
            var request = new BoundedBookingSearch.Request("new", "new-service", 180, 60, POINT);
            var result = new BoundedBookingSearch(snapshot, request, BoundedBookingSearch.Limits.defaults(), () -> { }).search(true);
            assertTrue(result.complete());
            Set<Instant> windows = new HashSet<>();
            for (var candidate : result.candidates()) {
                windows.add(candidate.window().start());
                var validation = candidate.validation();
                assertTrue(validation.feasible());
                if (!withLunch) { assertFalse(validation.lunches().containsKey("a")); continue; }
                Instant eats = Required.value(validation.lunches().get("a"), "the offer's lunch");
                Instant done = Required.value(eats.plusSeconds(3600));
                assertFalse(eats.isBefore(lunchFrom) || done.isAfter(lunchTo), "lunch " + eats + " outside its window");
                for (var job : Map.of("old", 60L, "new", 180L).entrySet()) {
                    Instant starts = Required.value(validation.arrivals().get(job.getKey()), "the offer's " + job.getKey() + " arrival");
                    assertTrue(!done.isAfter(starts) || !eats.isBefore(starts.plusSeconds(job.getValue() * 60)),
                            "lunch " + eats + " overlaps " + job.getKey() + " at " + starts);
                }
            }
            offered.put(withLunch, windows);
        }
        Set<Instant> without = Required.value(offered.get(false)), with = Required.value(offered.get(true));
        assertFalse(with.isEmpty(), order + ": the day still has room for the job beside the lunch");
        assertTrue(without.containsAll(with), order + ": lunch never adds a window");
        assertTrue(without.size() > with.size(), order + ": lunch takes away windows: " + without + " against " + with);
    }

    private static BoundedBookingSearch.Candidate candidate(BoundedBookingSearch.Candidate source, long cost, String fairness) {
        return new BoundedBookingSearch.Candidate(source.window(), source.technicianId(), source.arrangement(), source.overtimeDelta(), cost,
                new BigDecimal(fairness), source.changedAssignments(), source.insertionPosition(), source.source(), source.validation());
    }

    private static BookingSnapshot fixture(int duration, boolean hold, boolean secondTechnician, int overtime) {
        Map<String, Technician> technicians = new HashMap<>();
        technicians.put("a", new Technician("a", START, END, 240, overtime,
                Required.value(Set.of("old-service", "new-service")), Required.value(List.of()), POINT, POINT, 1));
        if (secondTechnician) technicians.put("b", new Technician("b", START, END, 120, 0,
                Required.value(Set.of("old-service")), Required.value(List.of()), POINT, POINT, 2));
        var visit = new Visit("old", "old-job", "old-service", START, END, duration, POINT, "a", START, hold);
        Map<String, List<String>> routes = new HashMap<>();
        routes.put("a", List.of("old"));
        if (secondTechnician) routes.put("b", List.of());
        Map<String, DayPlan.RoadLeg> legs = new HashMap<>();
        for (String from : List.of("a", "b", "old", "new")) for (String to : List.of("old", "new", "a:return", "b:return"))
            if (!from.equals(to)) legs.put(from + ">" + to, new DayPlan.RoadLeg(60, 100));
        Day day = new Day(technicians, Required.value(Map.<String, Visit>of("old", visit)), new Arrangement(routes), 1, new Roads(legs, Required.value(Set.of())));
        Day empty = new Day(Required.value(Map.of()), Required.value(Map.of()), new Arrangement(Required.value(Map.of())), 0,
                new Roads(Required.value(Map.of()), Required.value(Set.of())));
        Map<LocalDate, Day> days = new HashMap<>();
        for (LocalDate date : BookingCalendar.bookingDates(CAPTURED)) days.put(date, date.equals(DAY) ? day : empty);
        return new BookingSnapshot("metro", Required.value(ZoneId.of("America/Chicago")), CAPTURED, "configuration", "roads", SchedulingPolicy.Rules.defaults(), RATES, days, Required.value(Set.copyOf(days.keySet())));
    }
}
