package dev.waterflex.scheduler.optimizer;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.Required;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Keeps {@code scheduler-rs/fixtures/route-timings.jsonl} equal to what both Java timings say of the same made-up routes,
 * and to what Java says of them kept at made-up planned starts.
 * The Rust engine's {@code java_parity} test must time every one of them the same way, so a change to either side's
 * timing fails one of the two tests. After an intended change, write the file again with
 * {@code ./mvnw -pl scheduler-service -am test -Dtest=EngineFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write}.
 * {@code -Dengine.fixtures.count} and {@code -Dengine.fixtures.file} write a larger set somewhere else.
 */
class EngineFixtureTest {
    private static final Instant MIDNIGHT = Required.value(Instant.parse("2027-01-05T06:00:00Z"));
    private static final int COMMITTED = 400;
    /**
     * Later routes that break a rule in a way the first ones do not show: a lunch that found no place on the road, one
     * due to the second, and one that could be thought to come before the first drive.
     */
    private static final int[] TELLING = {574, 1480, 1482, 1969, 2162, 2398, 2963, 4292, 5316};
    private static final ObjectMapper JSON = new ObjectMapper();

    @Test void theCommittedRouteTimingsAreJavas() throws IOException {
        Path committed = Path.of("..", "scheduler-rs", "fixtures", "route-timings.jsonl");
        if (!"write".equals(System.getProperty("engine.fixtures"))) {
            assertEquals(Files.readString(committed), lines(COMMITTED), "the Rust engine's fixtures are not what Java says now");
            return;
        }
        Path file = Path.of(Required.value(System.getProperty("engine.fixtures.file", committed.toString())));
        Files.createDirectories(Required.value(file.toAbsolutePath().getParent()));
        Files.writeString(file, lines(Integer.getInteger("engine.fixtures.count", COMMITTED)));
    }

    private static String lines(int count) throws IOException {
        Map<String, DayPlan> plans = new LinkedHashMap<>();
        for (int example = 0; example < count; example++) plans.put("route-" + example, plan(random(example), false));
        for (int example : TELLING) plans.putIfAbsent("route-" + example, plan(random(example), false));
        for (int example = 0; example < count / 4; example++) plans.put("evening-" + example, plan(random(example), true));
        int all = plans.size();
        plans.values().removeIf(plan -> disagreesOnPartMinutes(Required.value(plan)));
        int without = all - plans.size();
        assertTrue(without <= Math.max(1, count / 500), without + " of " + all + " routes left out");
        StringBuilder lines = new StringBuilder();
        for (var named : plans.entrySet()) {
            String name = Required.value(named.getKey());
            DayPlan plan = Required.value(named.getValue());
            ObjectNode line = Required.value(JSON.createObjectNode());
            line.set("day", EngineDays.day(name, plan, MIDNIGHT));
            expect(line, plan, name);
            keep(line, plan);
            lines.append(JSON.writeValueAsString(line)).append('\n');
        }
        return Required.value(lines.toString());
    }

    private static Random random(int example) { return new Random(20261224L * 31 + example); }

    /**
     * Whether a window that is not on a whole minute makes the two Java timings differ. The scoring timing rounds the wait
     * at each stop down to minutes and the validator reads it exactly, so they can differ by a minute on such a day, and
     * there is then no one Java timing to hold the Rust engine to. On whole minutes they always agree, and must here.
     */
    private static boolean disagreesOnPartMinutes(DayPlan plan) {
        if (plan.getVisits().stream().allMatch(visit -> visit.getWindowStart().getEpochSecond() % 60 == 0)) return false;
        var scored = RouteTimeline.evaluate(plan.getFacts(), Required.value(plan.getRoutes().getFirst()));
        var checked = RouteEvaluator.evaluate(plan);
        return checked.feasible() != (scored.hardPenalty() == 0) || checked.feasible() && !checked.arrivals().equals(scored.arrivals());
    }

    /** What both Java timings say, once they agree; null when the route has no timing that keeps every rule, and then also what it breaks. */
    private static void expect(ObjectNode line, DayPlan plan, String name) {
        TechRoute route = Required.value(plan.getRoutes().getFirst());
        var scored = RouteTimeline.evaluate(plan.getFacts(), route);
        var checked = RouteEvaluator.evaluate(plan);
        assertEquals(checked.feasible(), scored.hardPenalty() == 0, "feasibility of " + name);
        if (!checked.feasible()) {
            line.putNull("expected");
            // What the daily proposal's 422 tells the host about a route that does not hold.
            var broken = Required.value(DayScoreCalculator.violations(plan).getFirst());
            line.putObject("broken").put("unqualified", broken.unqualifiedVisits()).put("roads", broken.unavailableRoads()).put("late", broken.latenessSeconds())
                    .put("outside", broken.outsideHoursSeconds()).put("over", broken.capacityMinutes()).put("lunch", broken.lunchSeconds());
            return;
        }
        assertEquals(checked.arrivals(), scored.arrivals(), "arrivals of " + name);
        assertEquals(checked.lunches().get(route.getId()), scored.lunch(), "lunch of " + name);
        assertEquals(List.of(checked.paidMinutes(), checked.overtimeMinutes(), checked.bufferSeconds(), checked.waitingMinutes()),
                List.of(scored.paidMinutes(), scored.overtimeMinutes(), scored.bufferSeconds(), scored.waitingMinutes()), "resources of " + name);
        assertEquals(checked.paidMinutes(), checked.paidMinutes(route), "the only route's paid minutes of " + name);
        write(Required.value(line.putObject("expected")), route, checked);
    }

    /** The same route kept at its visits' planned starts, or why it does not hold at them. */
    private static void keep(ObjectNode line, DayPlan plan) {
        TechRoute route = Required.value(plan.getRoutes().getFirst());
        ArrayNode starts = line.putArray("starts");
        for (PlanVisit visit : route.getVisits()) starts.add(EngineDays.seconds(Required.value(visit.getOriginalPlannedStart()), MIDNIGHT));
        var kept = RouteEvaluator.evaluateAtPlannedStarts(plan);
        if (kept.feasible()) {
            assertEquals(kept.paidMinutes(), kept.paidMinutes(route), "the only route's paid minutes at its planned starts");
            write(Required.value(line.putObject("kept")), route, kept);
        } else line.put("unheld", Required.value(kept.unheld().get(route.getId())).name());
    }

    private static void write(ObjectNode expected, TechRoute route, RouteEvaluator.Result checked) {
        expected.put("costCents", checked.costCents()).put("paidMinutes", checked.paidMinutes()).put("overtimeMinutes", checked.overtimeMinutes())
                .put("driveMinutes", checked.driveMinutes()).put("waitingMinutes", checked.waitingMinutes()).put("meters", checked.meters()).put("bufferSeconds", checked.bufferSeconds());
        Instant lunch = checked.lunches().get(route.getId());
        if (lunch == null) expected.putNull("lunch"); else expected.put("lunch", EngineDays.seconds(lunch, MIDNIGHT));
        ArrayNode arrivals = expected.putArray("arrivals"), trips = expected.putArray("trips");
        for (PlanVisit visit : route.getVisits()) arrivals.add(EngineDays.seconds(Required.value(checked.arrivals().get(visit.getId())), MIDNIGHT));
        for (RouteEvaluator.WorkingSegment trip : checked.segments().getOrDefault(route.getId(), List.of()))
            trips.addArray().add(EngineDays.seconds(trip.departure(), MIDNIGHT)).add(EngineDays.seconds(trip.returnedAt(), MIDNIGHT)).add(trip.visitIds().size());
    }

    /**
     * One technician's route, most of it built around a day that works: each window opens around the time the technician
     * would come by. Time off, a lunch under either order, a buffer, a tight paid limit, overtime and a missing road each
     * appear in a share of the routes. An {@code evening} route begins its work in the last two hours of the shift, so
     * that much of it, and sometimes the lunch, comes after the shift. The planned starts are the times the technician
     * comes by, with an extra hour or less before some of them.
     */
    private static DayPlan plan(Random random, boolean evening) {
        int start = 420 + random.nextInt(9) * 15, end = start + 480 + random.nextInt(5) * 15;
        int overtime = random.nextInt(4) == 0 ? 15 + random.nextInt(60) : 0;
        int paid = random.nextInt(3) == 0 ? 240 + random.nextInt(240) : 540;
        TechRoute route = new TechRoute("t", at(start), at(end), paid, overtime, Required.value(Set.of("s")));
        List<int[]> off = new ArrayList<>();
        for (int count = random.nextInt(4) == 0 ? 1 + random.nextInt(2) : 0; count > 0; count--) {
            int from = start - 30 + random.nextInt(end - start), until = from + 30 + random.nextInt(120);
            off.add(new int[]{from, until}); route.getUnavailable().add(new TechRoute.Unavailable(at(from), at(until)));
        }
        if (random.nextInt(2) == 0) {
            int minutes = 15 + random.nextInt(4) * 15, from = start + 120 + random.nextInt(90), until = from + minutes + random.nextInt(120);
            if (until <= end && off.stream().allMatch(each -> each[1] <= from || until <= each[0]))
                route.setLunch(new TechRoute.Lunch(at(from), at(until), minutes, random.nextBoolean() ? TechRoute.LunchOrder.LUNCH_THEN_DRIVE : TechRoute.LunchOrder.DRIVE_THEN_LUNCH));
        }
        int count = random.nextInt(7);
        List<PlanVisit> visits = new ArrayList<>(); List<String> places = new ArrayList<>(List.of("t"));
        int[][] minutes = new int[count + 1][count + 1];
        for (int[] row : minutes) for (int to = 0; to <= count; to++) row[to] = random.nextInt(40);
        long clock = (evening ? end - 120 : start) * 60L + random.nextInt(evening ? 120 : 60) * 60L, later = 0;
        // Its own numbers, so that the routes stay as they are.
        Random moved = new Random(clock);
        for (int index = 0; index < count; index++) {
            clock += minutes[index][index + 1] * 60L;
            for (int[] each : off) if (clock >= each[0] * 60L - 3600 && clock < each[1] * 60L) clock = each[1] * 60L + minutes[0][index + 1] * 60L;
            // One route in eight has times that are not whole minutes.
            long open = clock - random.nextInt(120) * 60L - (random.nextInt(8) == 0 ? random.nextInt(60) : 0), close = open + (45 + random.nextInt(200)) * 60L;
            int length = 10 + random.nextInt(70);
            if (moved.nextInt(3) == 0) later += moved.nextInt(60) * 60L;
            visits.add(new PlanVisit("v" + index, "s", second(open), second(close), length, "t", second(clock + later))); places.add("v" + index);
            clock = Math.max(clock, open) + (length + random.nextInt(20)) * 60L;
        }
        route.getVisits().addAll(visits);
        Map<String, DayPlan.RoadLeg> roads = new HashMap<>();
        for (int from = 0; from <= count; from++) for (int to = 0; to <= count; to++)
            if (random.nextInt(40) != 0) roads.put(places.get(from) + ">" + (to == 0 ? "t:return" : places.get(to)), new DayPlan.RoadLeg(minutes[from][to] * 60L, random.nextInt(40000)));
        PlanFacts.ArrivalBuffer buffer = random.nextBoolean() ? new PlanFacts.ArrivalBuffer(25, 15, 60) : random.nextInt(4) == 0 ? new PlanFacts.ArrivalBuffer(50, 0, 240) : PlanFacts.ArrivalBuffer.NONE;
        return new DayPlan(Required.value(List.of(route)), visits, roads, Required.value(Set.of()), new BigDecimal(random.nextInt(10) == 0 ? "0" : "30"),
                new BigDecimal("45.5"), new BigDecimal("0.67"), new BigDecimal("0"), 0, buffer);
    }
    private static Instant at(int minute) { return second(minute * 60L); }
    private static Instant second(long seconds) { return Required.value(MIDNIGHT.plusSeconds(seconds)); }
}
