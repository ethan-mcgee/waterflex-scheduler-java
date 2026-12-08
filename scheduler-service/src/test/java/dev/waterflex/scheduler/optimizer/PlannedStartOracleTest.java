package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Monetary;
import dev.waterflex.scheduler.Required;
import java.time.Instant;
import java.util.*;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Exhaustive minute-grid oracle for routes kept at their planned starts ({@link RouteEvaluator#evaluateAtPlannedStarts}),
 * independent of {@link PlannedStartTiming}: for fixed arrivals it walks every departure minute of every segment, every
 * lunch start minute and every place the lunch order allows (the start point before departure, each customer after its
 * job for lunch then drive or on arrival before it for drive then lunch, the end point after return), and keeps the best
 * by the evaluator's order: overtime, cost, waiting, paid minutes, departures, then the earlier lunch.
 */
class PlannedStartOracleTest {
    private static final Instant START = Required.value(Instant.parse("2026-09-23T08:00:00Z"));
    private static final int REGULAR_END = 180, BREAK_START = 60, BREAK_END = 90;
    private record Visit(int start, int windowStart, int windowEnd, int duration) { }
    private record Lunch(int block, int earliest, int latestEnd, int duration, TechRoute.LunchOrder order) {
        int latestStart() { return latestEnd - duration; }
    }
    /** A segment walked one way; {@code lunch} is its lunch start, or -1 where it takes none, and {@code customer} whether it is at a customer. */
    private record Option(int departure, long paid, long overtime, long waiting, long meters, int lunch, boolean customer) { }
    private static final int NONE = -3, START_POINT = -2, END_POINT = -1;

    @Test void keptStartsMatchExhaustiveEnumeration() {
        int[] seen = check(47291, PlanFacts.ArrivalBuffer.NONE);
        int[] more = check(31337, new PlanFacts.ArrivalBuffer(25, 10, 30));
        // The fixtures must reach both outcomes and every kind of place, or the comparison proves little.
        assertTrue(seen[0] + more[0] >= 300, "feasible cases " + Arrays.toString(seen) + " " + Arrays.toString(more));
        assertTrue(seen[1] + more[1] >= 300, "infeasible cases " + Arrays.toString(seen) + " " + Arrays.toString(more));
        assertTrue(seen[2] + more[2] >= 150, "lunches at a customer " + Arrays.toString(seen) + " " + Arrays.toString(more));
        assertTrue(seen[3] + more[3] >= 60, "lunches at the start or end point " + Arrays.toString(seen) + " " + Arrays.toString(more));
    }

    /**
     * A day the scheduler timed, kept at the starts it gave, keeps its timing: the same lunch, cost, paid minutes,
     * overtime and waiting. So a host that switches the day view to kept starts draws every unchanged day as before.
     */
    @Test void keepingTheSchedulersOwnStartsKeepsItsTiming() {
        Random random = new Random(90210);
        int compared = 0;
        for (int example = 0; example < 400; example++) {
            Fixture fixture = fixture(random, example, PlanFacts.ArrivalBuffer.NONE);
            RouteEvaluator.Result timed = RouteEvaluator.evaluate(fixture.plan(fixture.visits()));
            if (!timed.feasible()) continue;
            List<Visit> kept = new ArrayList<>();
            for (int index = 0; index < fixture.visits().size(); index++) {
                Visit visit = Required.value(fixture.visits().get(index));
                Instant arrival = Required.value(timed.arrivals().get("v" + index));
                kept.add(new Visit(minutes(arrival), visit.windowStart(), visit.windowEnd(), visit.duration()));
            }
            RouteEvaluator.Result again = RouteEvaluator.evaluateAtPlannedStarts(fixture.plan(kept));
            String label = fixture.label();
            assertTrue(again.feasible(), "kept " + label);
            assertEquals(timed.arrivals(), again.arrivals(), "arrivals " + label);
            assertEquals(timed.lunches(), again.lunches(), "lunch " + label);
            assertEquals(timed.costCents(), again.costCents(), "cost " + label);
            assertEquals(timed.paidMinutes(), again.paidMinutes(), "paid " + label);
            assertEquals(timed.overtimeMinutes(), again.overtimeMinutes(), "overtime " + label);
            assertEquals(timed.waitingMinutes(), again.waitingMinutes(), "waiting " + label);
            compared++;
        }
        assertTrue(compared >= 100, "compared " + compared);
    }

    /** The route's facts; {@code plan} builds it with the given planned starts. */
    private record Fixture(int example, List<Visit> visits, Map<String, DayPlan.RoadLeg> roads, int[][] blocks, @Nullable Lunch lunch,
                           int limit, int overtimeLimit, boolean absence, PlanFacts.ArrivalBuffer buffer) {
        DayPlan plan(List<Visit> starts) {
            TechRoute route = new TechRoute("t", time(0), time(REGULAR_END), limit, overtimeLimit, Required.value(Set.of("s")));
            if (absence) route.getUnavailable().add(new TechRoute.Unavailable(time(BREAK_START), time(BREAK_END)));
            Lunch known = lunch;
            if (known != null) route.setLunch(new TechRoute.Lunch(time(known.earliest()), time(known.latestEnd()), known.duration(), known.order()));
            List<PlanVisit> planned = new ArrayList<>();
            for (int index = 0; index < starts.size(); index++) {
                Visit visit = Required.value(starts.get(index));
                planned.add(new PlanVisit("v" + index, "s", time(visit.windowStart()), time(visit.windowEnd()), visit.duration(), "t", time(visit.start())));
            }
            route.getVisits().addAll(planned);
            return new DayPlan(Required.value(List.of(route)), planned, roads, Required.value(Set.of()), Monetary.legacy(30), Monetary.legacy(45),
                    Monetary.legacy(.67), Monetary.legacy(0), 0, buffer);
        }
        String label() { return buffer + " " + lunch + " absence " + absence + " " + visits + " case " + example; }
    }

    private static Fixture fixture(Random random, int example, PlanFacts.ArrivalBuffer buffer) {
        boolean absence = random.nextBoolean();
        int overtimeLimit = random.nextInt(31), end = REGULAR_END + overtimeLimit;
        int[][] blocks = absence ? new int[][]{{0, BREAK_START}, {BREAK_END, end}} : new int[][]{{0, end}};
        Lunch lunch = null;
        if (random.nextInt(6) != 0) {
            int block = random.nextInt(blocks.length), from = blocks[block][0], to = Math.min(blocks[block][1], REGULAR_END);
            int duration = 5 + random.nextInt(31), earliest = from + random.nextInt(to - from - duration + 1);
            TechRoute.LunchOrder order = example % 2 == 0 ? TechRoute.LunchOrder.LUNCH_THEN_DRIVE : TechRoute.LunchOrder.DRIVE_THEN_LUNCH;
            lunch = new Lunch(block, earliest, earliest + duration + random.nextInt(to - earliest - duration + 1), duration, order);
        }
        Map<String, DayPlan.RoadLeg> roads = new HashMap<>();
        for (String from : List.of("t", "v0", "v1", "v2")) for (String to : List.of("v0", "v1", "v2", "t:return"))
            if (random.nextInt(40) != 0) roads.put(from + ">" + to, new DayPlan.RoadLeg(random.nextInt(16) * 60, random.nextInt(3000)));
        // Starts that roughly follow the roads, with room for a lunch, sometimes too early to reach or outside their window.
        List<Visit> visits = new ArrayList<>();
        int cursor = random.nextInt(25);
        String previous = "t";
        for (int index = 0; index < 3; index++) {
            DayPlan.RoadLeg leg = roads.get(previous + ">v" + index);
            int travel = leg == null ? 5 : (int) (leg.seconds() / 60), duration = 5 + random.nextInt(26);
            int start = cursor + travel + random.nextInt(45) - (random.nextInt(16) == 0 ? 1 + random.nextInt(10) : 0);
            if (absence && start < BREAK_END && start + duration > BREAK_START && random.nextBoolean()) start = BREAK_END + random.nextInt(30);
            start = Math.max(0, start);
            int windowStart = start - random.nextInt(31), windowEnd = start + 1 + random.nextInt(61);
            if (random.nextInt(20) == 0) windowStart = start + 1 + random.nextInt(10);
            visits.add(new Visit(start, Math.max(0, windowStart), Math.max(windowEnd, Math.max(0, windowStart) + 1), duration));
            cursor = start + duration;
            previous = "v" + index;
        }
        return new Fixture(example, Required.value(List.copyOf(visits)), roads, blocks, lunch, 100 + random.nextInt(111), overtimeLimit, absence, buffer);
    }

    /** Counts of feasible cases, infeasible cases, lunches at a customer and lunches at the start or end point. */
    private static int[] check(long seed, PlanFacts.ArrivalBuffer buffer) {
        Random random = new Random(seed);
        int[] seen = new int[4];
        for (int example = 0; example < 1000; example++) {
            Fixture fixture = fixture(random, example, buffer);
            List<Visit> visits = fixture.visits();
            @Nullable List<Option> best = enumerate(fixture);
            RouteEvaluator.Result evaluated = RouteEvaluator.evaluateAtPlannedStarts(fixture.plan(visits));
            String label = fixture.label();
            assertEquals(best != null, evaluated.feasible(), "feasibility " + label);
            if (best == null) { seen[1]++; continue; }
            seen[0]++;
            long paid = 0, overtime = 0, waiting = 0, meters = 0;
            for (Option option : best) { paid += option.paid(); overtime += option.overtime(); waiting += option.waiting(); meters += option.meters(); }
            assertEquals(paid, evaluated.paidMinutes(), "paid " + label);
            assertEquals(overtime, evaluated.overtimeMinutes(), "overtime " + label);
            assertEquals(waiting, evaluated.waitingMinutes(), "waiting " + label);
            assertEquals(rounded(cost(paid, overtime, meters)), evaluated.costCents(), "cost " + label);
            long inside = 0;
            for (int index = 0; index < visits.size(); index++) {
                Visit visit = Required.value(visits.get(index));
                assertEquals(time(visit.start()), evaluated.arrivals().get("v" + index), "arrival " + index + " " + label);
                int deadline = visit.windowEnd() - bufferMinutes(visit, buffer);
                if (visit.start() >= deadline) inside += (visit.start() - deadline) * 60L + 1;
            }
            assertEquals(inside, evaluated.bufferSeconds(), "buffer " + label);
            Lunch lunch = fixture.lunch();
            if (lunch == null) { assertTrue(evaluated.lunches().isEmpty(), "no lunch " + label); continue; }
            int expected = lunch.earliest();
            for (Option option : best) if (option.lunch() >= 0) expected = option.lunch();
            assertEquals(time(expected), evaluated.lunches().get("t"), "lunch " + label);
            boolean atCustomer = false;
            for (Option option : best) atCustomer |= option.customer();
            seen[atCustomer ? 2 : 3]++;
        }
        return seen;
    }

    /** The best timing at the fixture's planned starts, one option per segment, or null where none holds. */
    private static @Nullable List<Option> enumerate(Fixture fixture) {
        List<Visit> visits = fixture.visits();
        int[][] blocks = fixture.blocks();
        // Each visit belongs to the working interval holding it, start to end; consecutive visits of one interval are a segment.
        List<int[]> segments = new ArrayList<>();
        int last = -1;
        for (int index = 0; index < visits.size(); index++) {
            Visit visit = Required.value(visits.get(index));
            if (visit.start() < visit.windowStart() || visit.start() >= visit.windowEnd()) return null;
            int block = -1;
            for (int each = 0; each < blocks.length; each++) if (blocks[each][0] <= visit.start() && visit.start() + visit.duration() <= blocks[each][1]) block = each;
            if (block < 0 || block < last) return null;
            if (block != last) segments.add(new int[]{block, index, index + 1});
            else Required.value(segments.getLast())[2] = index + 1;
            last = block;
        }
        List<List<Option>> choices = new ArrayList<>();
        for (int[] segment : segments) {
            List<Option> options = options(fixture, segment[0], segment[1], segment[2]);
            if (options.isEmpty()) return null;
            choices.add(options);
        }
        @Nullable List<Option> best = null;
        for (List<Option> each : product(choices)) {
            List<Option> chosen = Required.value(each);
            long paid = 0, overtime = 0;
            for (Option option : chosen) { paid += option.paid(); overtime += option.overtime(); }
            if (paid > fixture.limit() || overtime > fixture.overtimeLimit()) continue;
            if (best == null || better(chosen, best)) best = chosen;
        }
        return best;
    }

    /** Every way to walk visits {@code first} to {@code end} (exclusive) in working interval {@code block}. */
    private static List<Option> options(Fixture fixture, int block, int first, int end) {
        List<Visit> visits = fixture.visits();
        int[][] blocks = fixture.blocks();
        Lunch lunch = fixture.lunch() != null && Required.value(fixture.lunch()).block() == block ? fixture.lunch() : null;
        List<Integer> places = new ArrayList<>();
        if (lunch == null) places.add(NONE);
        else { places.add(START_POINT); for (int visit = first; visit < end; visit++) places.add(visit); places.add(END_POINT); }
        boolean lunchFirst = lunch != null && lunch.order() == TechRoute.LunchOrder.LUNCH_THEN_DRIVE;
        int firstLunch = lunch == null ? 0 : lunch.earliest(), lastLunch = lunch == null ? 0 : lunch.latestStart(), length = lunch == null ? 0 : lunch.duration();
        List<Option> options = new ArrayList<>();
        for (int departure = blocks[block][0]; departure <= blocks[block][1]; departure++) for (int start = firstLunch; start <= lastLunch; start++)
        for (int place : places) {
            if (place == START_POINT && start + length > departure) continue;
            int cursor = departure; long waiting = 0, meters = 0; boolean valid = true;
            String previous = "t";
            for (int visit = first; visit < end; visit++) {
                DayPlan.RoadLeg leg = fixture.roads().get(previous + ">v" + visit);
                if (leg == null) { valid = false; break; }
                Visit planned = Required.value(visits.get(visit));
                cursor += (int) (leg.seconds() / 60); meters += leg.meters();
                // Drive then lunch: the technician has arrived and eats before the job.
                if (place == visit && !lunchFirst) {
                    if (start < cursor) { valid = false; break; }
                    waiting += start - cursor; cursor = start + length;
                }
                // The job starts at its planned start, never earlier and never later.
                if (cursor > planned.start()) { valid = false; break; }
                waiting += planned.start() - cursor; cursor = planned.start() + planned.duration();
                previous = "v" + visit;
                // Lunch then drive: the job is done and the technician eats there before the drive on.
                if (place == visit && lunchFirst) {
                    if (start < cursor) { valid = false; break; }
                    waiting += start - cursor; cursor = start + length;
                }
            }
            DayPlan.RoadLeg home = fixture.roads().get(previous + ">t:return");
            if (!valid || home == null) continue;
            cursor += (int) (home.seconds() / 60); meters += home.meters();
            if (cursor > blocks[block][1]) continue;
            if (place == END_POINT && start < cursor) continue;
            long paid = cursor - departure - (place >= 0 ? length : 0), overtime = Math.max(0, cursor - Math.max(departure, REGULAR_END));
            options.add(new Option(departure, paid, overtime, waiting, meters, place == NONE ? -1 : start, place >= 0));
        }
        return options;
    }

    private static List<List<Option>> product(List<List<Option>> choices) {
        List<List<Option>> combined = new ArrayList<>();
        combined.add(new ArrayList<>());
        for (List<Option> options : choices) {
            List<List<Option>> next = new ArrayList<>();
            for (List<Option> prefix : combined) for (Option option : options) { List<Option> grown = new ArrayList<>(prefix); grown.add(option); next.add(grown); }
            combined = next;
        }
        return combined;
    }

    /** The evaluator's order: overtime, cost, waiting, paid, then each departure, then the lunch start. */
    private static boolean better(List<Option> first, List<Option> second) {
        long[] left = totals(first), right = totals(second);
        if (left[1] != right[1]) return left[1] < right[1];
        long leftCost = cost(left[0], left[1], left[2]), rightCost = cost(right[0], right[1], right[2]);
        if (leftCost != rightCost) return leftCost < rightCost;
        if (left[3] != right[3]) return left[3] < right[3];
        if (left[0] != right[0]) return left[0] < right[0];
        for (int index = 0; index < first.size(); index++) {
            int one = Required.value(first.get(index)).departure(), other = Required.value(second.get(index)).departure();
            if (one != other) return one < other;
        }
        for (int index = 0; index < first.size(); index++) {
            int one = Required.value(first.get(index)).lunch(), other = Required.value(second.get(index)).lunch();
            if (one != other) return one < other;
        }
        return false;
    }
    private static long[] totals(List<Option> chosen) {
        long[] totals = new long[4];
        for (Option option : chosen) { totals[0] += option.paid(); totals[1] += option.overtime(); totals[2] += option.meters(); totals[3] += option.waiting(); }
        return totals;
    }

    /** The oracle's own buffer rule, on the minute grid: a share of the window, held to the bounds and half the window. */
    private static int bufferMinutes(Visit visit, PlanFacts.ArrivalBuffer buffer) {
        int minutes = visit.windowEnd() - visit.windowStart();
        int held = Math.min(Math.max(minutes * buffer.percent() / 100, buffer.minMinutes()), buffer.maxMinutes());
        return Math.min(held, minutes / 2);
    }
    /** The cost numerator at 30 an hour regular, 45 overtime and .67 a mile, over the meters-per-mile denominator 201168. */
    private static long cost(long paid, long overtime, long meters) { return ((paid - overtime) * 50 + overtime * 75) * 201168 + meters * 8375; }
    private static long rounded(long numerator) { return numerator / 201168 + (numerator % 201168 * 2 >= 201168 ? 1 : 0); }
    private static Instant time(int minutes) { return Required.value(START.plusSeconds(minutes * 60L)); }
    private static int minutes(Instant instant) { return (int) java.time.Duration.between(START, instant).toMinutes(); }
}
