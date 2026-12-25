package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.Monetary;
import java.time.Instant;
import java.util.*;
import org.jspecify.annotations.Nullable;

/**
 * Scoring timing: dynamic programming over contiguous visit groups and working intervals. Reads the fact revision's
 * indexed roads, and builds the per-visit arrival map only when the caller asked for arrivals: the score needs the
 * route's minutes, meters and departures alone, and a solve evaluates this hundreds of thousands of times. Times are
 * long nanoseconds after {@code origin}, the route's shift start, with {@link RouteTimeline}'s readings.
 */
final class RouteTimingSearch {
    /** A working interval as offsets from the route's origin. */
    record Block(long start, long end) { }
    /**
     * {@code departures} are offsets from the route's origin, one per working interval used. {@code buffer} is the
     * whole seconds of late-arrival buffer the visits' arrivals use ({@link PlanFacts.ArrivalBuffer}). {@code lunch}
     * holds the lunch start as an offset once the timing has passed the lunch's working interval, and is empty before
     * it and on a day without a lunch.
     */
    record Timing(long paid, long overtime, long drive, long waiting, long meters, long buffer,
            Map<String, Instant> arrivals, long[] departures, long[] lunch) { }
    private static final long[] NONE = {};
    private static final Timing EMPTY = new Timing(0, 0, 0, 0, 0, 0, Required.value(Map.of()), NONE, NONE);
    private RouteTimingSearch() { }

    /**
     * The best timing. The usual pass never plans an arrival later into a buffer than it must, so it can refuse a route for
     * its paid minutes while waiting is left; only then a second pass also tries the later departures that spend buffer.
     */
    static @Nullable Timing solve(PlanFacts facts, TechRoute route, Instant origin, TechRoute.Clock clock, boolean withArrivals) {
        boolean @Nullable [] refused = facts.arrivalBuffer().none() ? null : new boolean[1];
        Timing usual = usual(facts, route, origin, clock, withArrivals, refused);
        return refused != null && refused[0] ? spending(facts, route, origin, clock, withArrivals) : usual;
    }

    /** Every departure minute that absorbs waiting, up to the window ends and the latest lunch start, buffer spent or not. */
    private static @Nullable Timing spending(PlanFacts facts, TechRoute route, Instant origin, TechRoute.Clock clock, boolean withArrivals) {
        List<Block> blocks = clock.blocks();
        int count = route.getVisits().size();
        TechRoute.LunchClock lunch = clock.lunch();
        List<List<Timing>> frontier = states(count);
        Required.value(frontier.getFirst()).add(EMPTY);
        for (int interval = 0; interval < blocks.size(); interval++) {
            List<List<Timing>> next = states(count);
            TechRoute.@Nullable LunchClock here = lunch != null && lunch.block() == interval ? lunch : null;
            for (int first = 0; first <= count; first++) {
                List<Timing> prefixes = Required.value(frontier.get(first));
                if (prefixes.isEmpty()) continue;
                for (Timing prefix : prefixes) retain(next, first, here == null ? Required.value(prefix) : withLunch(Required.value(prefix), here.earliest()), facts);
                List<List<Timing>> parts = spendingSegments(facts, route, origin, clock, here, Required.value(blocks.get(interval)), first, withArrivals);
                for (int end = first + 1; end <= count; end++) for (Timing part : Required.value(parts.get(end))) for (Timing prefix : prefixes) {
                    Timing combined = append(Required.value(prefix), Required.value(part));
                    if (within(route, combined)) retain(next, end, combined, facts);
                }
            }
            frontier = next;
        }
        return Required.value(frontier.get(count)).stream().min((first, second) -> compare(Required.value(first), Required.value(second), facts)).orElse(null);
    }

    private static List<List<Timing>> spendingSegments(PlanFacts facts, TechRoute route, Instant origin, TechRoute.Clock clock, TechRoute.@Nullable LunchClock lunch,
            Block block, int first, boolean withArrivals) {
        RoadMatrix roads = facts.roads();
        int count = route.getVisits().size(), technician = route.roadNumber(facts);
        List<List<Timing>> cells = states(count);
        PlanFacts.ArrivalBuffer reserve = facts.arrivalBuffer();
        Lane plain = new Lane(LunchAt.END, -1, technician, withArrivals); plain.stops = new ArrayList<>();
        List<Lane> lanes = new ArrayList<>();
        if (lunch != null) { Lane start = new Lane(LunchAt.START, -1, technician, withArrivals); start.stops = new ArrayList<>(); lanes.add(start); }
        for (int index = first; index < count; index++) {
            if (lunch != null && (index == first || plain.cursor <= lunch.latestStart()))
                lanes.add(plain.fork(lunch.order().beforeTheDrive() ? LunchAt.AFTER : LunchAt.BEFORE, index, withArrivals));
            PlanVisit visit = Required.value(route.getVisits().get(index));
            if (!step(roads, facts, origin, clock.origin(), reserve, true, lunch, block, first, index, visit, plain, withArrivals)) break;
            for (Iterator<Lane> live = lanes.iterator(); live.hasNext();)
                if (!step(roads, facts, origin, clock.origin(), reserve, true, lunch, block, first, index, visit, Required.value(live.next()), withArrivals)) live.remove();
            List<Timing> cell = Required.value(cells.get(index + 1));
            for (Lane lane : lanes) spend(cell, roads, origin, lunch, block, clock.shiftEnd(), technician, Required.value(lane), facts);
            spend(cell, roads, origin, lunch, block, clock.shiftEnd(), technician, plain, facts);
        }
        return cells;
    }
    /** The lane's usual timing, then one for each later departure minute its windows, its lunch and its waiting allow. */
    private static void spend(List<Timing> cell, RoadMatrix roads, Instant origin, TechRoute.@Nullable LunchClock lunch, Block block, long shiftEnd, int technician, Lane lane, PlanFacts facts) {
        long usual = Math.max(0, Math.min(lane.waiting, lane.slack));
        for (long delay = usual; delay <= lane.waiting; delay++) {
            long buffer = delay == usual ? lane.buffer : lane.bufferAt(delay, lunch);
            if (buffer < 0) return;
            keep(cell, finish(roads, origin, lunch, block, shiftEnd, technician, lane, delay, buffer), facts);
        }
    }

    private static @Nullable Timing usual(PlanFacts facts, TechRoute route, Instant origin, TechRoute.Clock clock, boolean withArrivals, boolean @Nullable [] refused) {
        List<Block> blocks = clock.blocks();
        int count = route.getVisits().size();
        if (count == 0) return EMPTY;
        if (blocks.isEmpty()) return null;
        TechRoute.LunchClock lunch = clock.lunch();
        if (blocks.size() == 1) {
            // One interval: only the complete route is read, so no array of every return point is made.
            if (lunch == null) {
                Timing timing = segments(facts, route, origin, clock, Required.value(blocks.getFirst()), 0, null, withArrivals);
                return timing != null && within(route, timing, refused) ? timing : null;
            }
            @Nullable Timing best = null;
            for (Timing each : Required.value(lunchSegments(facts, route, origin, clock, lunch, Required.value(blocks.getFirst()), 0, false, withArrivals).get(count))) {
                Timing option = Required.value(each);
                if (within(route, option, refused) && (best == null || compare(option, best, facts) < 0)) best = option;
            }
            return best;
        }
        // The non-dominated timings by the number of visits they cover, walked in ascending order as a sorted map would be.
        List<List<Timing>> frontier = states(count);
        Required.value(frontier.getFirst()).add(EMPTY);
        for (int interval = 0; interval < blocks.size(); interval++) {
            List<List<Timing>> next = states(count);
            for (int first = 0; first <= count; first++) {
                List<Timing> prefixes = Required.value(frontier.get(first));
                if (prefixes.isEmpty()) continue;
                if (lunch != null && lunch.block() == interval) {
                    // A route that skips the lunch's interval takes the lunch at its earliest start, wherever it is.
                    for (Timing prefix : prefixes) retain(next, first, withLunch(Required.value(prefix), lunch.earliest()), facts);
                    List<List<Timing>> parts = lunchSegments(facts, route, origin, clock, lunch, Required.value(blocks.get(interval)), first, true, withArrivals);
                    for (int end = first + 1; end <= count; end++) for (Timing part : Required.value(parts.get(end))) for (Timing prefix : prefixes) {
                        Timing combined = append(Required.value(prefix), Required.value(part));
                        if (within(route, combined, refused)) retain(next, end, combined, facts);
                    }
                    continue;
                }
                for (Timing prefix : prefixes) retain(next, first, Required.value(prefix), facts);
                @Nullable Timing[] options = new @Nullable Timing[count + 1];
                segments(facts, route, origin, clock, Required.value(blocks.get(interval)), first, options, withArrivals);
                for (int end = first + 1; end <= count; end++) {
                    Timing part = options[end];
                    if (part == null) continue;
                    for (Timing prefix : prefixes) {
                        Timing combined = append(Required.value(prefix), part);
                        if (within(route, combined, refused)) retain(next, end, combined, facts);
                    }
                }
            }
            frontier = next;
        }
        List<Timing> complete = Required.value(frontier.get(count));
        return complete.stream().min((first, second) -> compare(Required.value(first), Required.value(second), facts)).orElse(null);
    }

    private static List<List<Timing>> states(int count) {
        List<List<Timing>> states = new ArrayList<>(count + 1);
        for (int visits = 0; visits <= count; visits++) states.add(new ArrayList<>());
        return states;
    }

    /**
     * Reuse forward timing/resource prefixes for every possible return point in this interval: with {@code options},
     * cell {@code end} receives the timing that returns after the visit before {@code end}, or stays null where none
     * fits. Without it only the complete route's timing is made, and returned (null where none fits).
     */
    private static @Nullable Timing segments(PlanFacts facts, TechRoute route, Instant origin, TechRoute.Clock clock, Block block, int first,
            @Nullable Timing @Nullable [] options, boolean withArrivals) {
        RoadMatrix roads = facts.roads();
        boolean everyEnd = options != null;
        @Nullable Timing complete = null;
        // Arrival bookkeeping exists only for a caller that reads arrivals; the timing itself never depends on it.
        Map<String, Long> arrivals = withArrivals ? new LinkedHashMap<>() : Required.value(Map.of());
        Map<String, Long> cumulativeWaiting = withArrivals ? new HashMap<>() : Required.value(Map.of());
        long shiftEnd = clock.shiftEnd();
        // Window offsets are the visit's epoch nanoseconds less the shift start's: the same exact difference offset takes.
        @Nullable Long epoch = clock.origin();
        PlanFacts.ArrivalBuffer reserve = facts.arrivalBuffer();
        boolean buffered = !reserve.none();
        long departure = block.start(), cursor = departure;
        int technician = route.roadNumber(facts), previous = technician;
        long drive = 0, waiting = 0, meters = 0, buffer = 0, slack = Long.MAX_VALUE;
        for (int index = first; index < route.getVisits().size(); index++) {
            PlanVisit visit = Required.value(route.getVisits().get(index));
            int here = visit.roadNumber(facts);
            RoadMatrix.Leg leg = roads.leg(previous, here);
            if (leg == null) break;
            long travel = leg.bufferedMinutes();
            PlanVisit.Times times = epoch == null ? null : visit.times();
            long windowStart, windowEnd, duration;
            if (times != null && epoch != null) {
                windowStart = Math.subtractExact(times.windowStart(), epoch); windowEnd = Math.subtractExact(times.windowEnd(), epoch); duration = times.duration();
            } else {
                windowStart = RouteTimeline.offset(origin, visit.getWindowStart()); windowEnd = RouteTimeline.offset(origin, visit.getWindowEnd());
                duration = RouteTimeline.nanos(visit.getDurationMinutes());
            }
            if (index == first) {
                departure = Math.max(block.start(), Math.subtractExact(windowStart, RouteTimeline.nanos(travel)));
                cursor = departure;
            }
            long reached = Math.addExact(cursor, RouteTimeline.nanos(travel));
            long arrival = Math.max(reached, windowStart);
            if (arrival >= windowEnd) break;
            cursor = Math.addExact(arrival, duration);
            if (cursor > block.end()) break;
            waiting += RouteTimeline.minutes(arrival - reached);
            // The latest start the delay below may reach is the deadline less one nanosecond: the window end without a
            // buffer. An arrival already at or past its deadline holds the delay to the waiting before it, so a later
            // departure never adds buffer seconds; this arrival's own are the least any departure of this group gives.
            long deadline = buffered ? windowEnd - reserve.nanos(windowEnd - windowStart) : windowEnd;
            if (arrival >= deadline) {
                buffer = Math.addExact(buffer, Math.addExact(RouteTimeline.seconds(arrival - deadline), 1));
                slack = Math.min(slack, waiting);
            } else slack = Math.min(slack, RouteTimeline.minutes(deadline - 1 - arrival) + waiting);
            if (withArrivals) { arrivals.put(visit.getId(), arrival); cumulativeWaiting.put(visit.getId(), waiting); }
            drive += travel; meters += leg.meters(); previous = here;
            if (!everyEnd && index + 1 != route.getVisits().size()) continue;
            RoadMatrix.Leg home = roads.home(previous, technician);
            if (home == null) continue;
            long returned = Math.addExact(cursor, RouteTimeline.nanos(home.bufferedMinutes()));
            if (returned > block.end()) continue;
            long delay = Math.max(0, Math.min(waiting, slack));
            long actualDeparture = Math.addExact(departure, RouteTimeline.nanos(delay));
            Map<String, Instant> shifted;
            if (withArrivals) {
                shifted = new LinkedHashMap<>();
                for (var earliest : arrivals.entrySet()) {
                    long postponed = Math.max(0, delay - Required.value(cumulativeWaiting.get(earliest.getKey())));
                    shifted.put(Required.value(earliest.getKey()), RouteTimeline.instant(origin, Math.addExact(Required.value(earliest.getValue()), RouteTimeline.nanos(postponed))));
                }
            } else shifted = Required.value(Map.of());
            Timing timing = new Timing(RouteTimeline.minutes(returned - actualDeparture), Math.max(0, RouteTimeline.minutes(returned - Math.max(actualDeparture, shiftEnd))),
                    drive + home.bufferedMinutes(), waiting - delay, meters + home.meters(), buffer, shifted, new long[]{actualDeparture}, NONE);
            if (options != null) options[index + 1] = timing;
            else complete = timing;
        }
        return complete;
    }

    /**
     * Where a lane takes its lunch: not in this segment (then only at the end point), at the start point, or before or
     * after one visit's job. Both orders use START and END; at a customer, lunch then drive uses AFTER and drive then
     * lunch uses BEFORE.
     */
    private enum LunchAt { END, START, BEFORE, AFTER }
    /**
     * One way of walking the lunch interval's segment: lane 0 takes no lunch on the way, every other lane takes it at one
     * place. A lane is lane 0's walk until its lunch, so lanes fork from it there; afterwards no lane is ever earlier
     * than lane 0, so when lane 0 dies the segment ends.
     */
    private static final class Lane {
        final LunchAt at;
        final int index;
        long departure, cursor, drive, waiting, meters, buffer, slack = Long.MAX_VALUE, lunchAt, lunchWaiting;
        int previous;
        boolean lunched;
        /** Each visit's earliest arrival, the waiting up to it, its deadline and its window end; kept only for the second pass. */
        @Nullable List<long[]> stops;
        /** The buffer seconds of this delay, or -1 where it pushes a visit past its window or the lunch past its latest start. */
        long bufferAt(long delay, TechRoute.@Nullable LunchClock lunch) {
            long buffer = 0;
            for (long[] stop : Required.value(stops)) {
                long arrival = Math.addExact(stop[0], RouteTimeline.nanos(Math.max(0, delay - stop[1])));
                if (arrival >= stop[3]) return -1;
                if (arrival >= stop[2]) buffer = Math.addExact(buffer, Math.addExact(RouteTimeline.seconds(arrival - stop[2]), 1));
            }
            return lunched && Math.addExact(lunchAt, RouteTimeline.nanos(Math.max(0, delay - lunchWaiting))) > Required.value(lunch).latestStart() ? -1 : buffer;
        }
        final Map<String, Long> arrivals, cumulativeWaiting;
        Lane(LunchAt at, int index, int previous, boolean withArrivals) {
            this.at = at; this.index = index; this.previous = previous;
            arrivals = withArrivals ? new LinkedHashMap<>() : Required.value(Map.of());
            cumulativeWaiting = withArrivals ? new HashMap<>() : Required.value(Map.of());
        }
        private Lane(Lane source, LunchAt at, int index, boolean withArrivals) {
            this.at = at; this.index = index;
            departure = source.departure; cursor = source.cursor; drive = source.drive; waiting = source.waiting; meters = source.meters;
            buffer = source.buffer; slack = source.slack; previous = source.previous;
            List<long[]> known = source.stops; if (known != null) stops = new ArrayList<>(known);
            arrivals = withArrivals ? new LinkedHashMap<>(source.arrivals) : Required.value(Map.of());
            cumulativeWaiting = withArrivals ? new HashMap<>(source.cumulativeWaiting) : Required.value(Map.of());
        }
        Lane fork(LunchAt at, int index, boolean withArrivals) { return new Lane(this, at, index, withArrivals); }
        /** Takes the lunch at the earliest start from {@code free}, or reports that it cannot start in time. */
        boolean lunch(long free, TechRoute.LunchClock lunch) {
            long start = Math.max(free, lunch.earliest());
            if (start > lunch.latestStart()) return false;
            waiting += RouteTimeline.minutes(start - free);
            // The lunch may start as late as its latest start, inclusive, so its slack has no nanosecond off.
            slack = Math.min(slack, RouteTimeline.minutes(lunch.latestStart() - start) + waiting);
            lunchAt = start; lunchWaiting = waiting; lunched = true;
            return true;
        }
    }

    /**
     * The lunch interval's timings from visit {@code first}: cell {@code end} lists, in lane order, the timings no other
     * dominates that return after the visit before {@code end}: the start point, then each visit's job on the side of it
     * the lunch order names (after it for lunch then drive, before it for drive then lunch), then the end point. Every
     * cell is filled with {@code everyEnd}, otherwise only the complete route's. The timings of one cell share every
     * leg but may trade overtime against paid time, so the daily limits are applied by the caller.
     */
    private static List<List<Timing>> lunchSegments(PlanFacts facts, TechRoute route, Instant origin, TechRoute.Clock clock, TechRoute.LunchClock lunch,
            Block block, int first, boolean everyEnd, boolean withArrivals) {
        RoadMatrix roads = facts.roads();
        int count = route.getVisits().size();
        List<List<Timing>> cells = states(count);
        long shiftEnd = clock.shiftEnd();
        @Nullable Long epoch = clock.origin();
        PlanFacts.ArrivalBuffer reserve = facts.arrivalBuffer();
        boolean buffered = !reserve.none();
        int technician = route.roadNumber(facts);
        LunchAt atCustomer = lunch.order().beforeTheDrive() ? LunchAt.AFTER : LunchAt.BEFORE;
        Lane plain = new Lane(LunchAt.END, -1, technician, withArrivals);
        List<Lane> lanes = new ArrayList<>();
        lanes.add(new Lane(LunchAt.START, -1, technician, withArrivals));
        for (int index = first; index < count; index++) {
            // Lane 0's free time only grows, so once it passes the latest lunch start no later place can hold the lunch.
            if (index == first || plain.cursor <= lunch.latestStart()) lanes.add(plain.fork(atCustomer, index, withArrivals));
            PlanVisit visit = Required.value(route.getVisits().get(index));
            if (!step(roads, facts, origin, epoch, reserve, buffered, lunch, block, first, index, visit, plain, withArrivals)) break;
            for (Iterator<Lane> live = lanes.iterator(); live.hasNext();)
                if (!step(roads, facts, origin, epoch, reserve, buffered, lunch, block, first, index, visit, Required.value(live.next()), withArrivals)) live.remove();
            if (!everyEnd && index + 1 != count) continue;
            List<Timing> cell = Required.value(cells.get(index + 1));
            for (Lane lane : lanes) keep(cell, finish(roads, origin, lunch, block, shiftEnd, technician, Required.value(lane)), facts);
            keep(cell, finish(roads, origin, lunch, block, shiftEnd, technician, plain), facts);
        }
        return cells;
    }

    /** Walks one visit on one lane, taking the lane's lunch when it is due; false when the lane cannot go on. */
    private static boolean step(RoadMatrix roads, PlanFacts facts, Instant origin, @Nullable Long epoch, PlanFacts.ArrivalBuffer reserve, boolean buffered,
            TechRoute.@Nullable LunchClock lunch, Block block, int first, int index, PlanVisit visit, Lane lane, boolean withArrivals) {
        int here = visit.roadNumber(facts);
        RoadMatrix.Leg leg = roads.leg(lane.previous, here);
        if (leg == null) return false;
        long travel = leg.bufferedMinutes();
        PlanVisit.Times times = epoch == null ? null : visit.times();
        long windowStart, windowEnd, duration;
        if (times != null && epoch != null) {
            windowStart = Math.subtractExact(times.windowStart(), epoch); windowEnd = Math.subtractExact(times.windowEnd(), epoch); duration = times.duration();
        } else {
            windowStart = RouteTimeline.offset(origin, visit.getWindowStart()); windowEnd = RouteTimeline.offset(origin, visit.getWindowEnd());
            duration = RouteTimeline.nanos(visit.getDurationMinutes());
        }
        boolean lunchBefore = lane.at == LunchAt.BEFORE && lane.index == index;
        if (index == first) {
            // Leave so as to reach the first stop as it opens: the lunch, for a lunch before the first job.
            long opens = lunchBefore ? Required.value(lunch).earliest() : windowStart;
            long base = Math.max(block.start(), Math.subtractExact(opens, RouteTimeline.nanos(travel)));
            if (lane.at == LunchAt.START) base = Math.max(base, Math.addExact(Required.value(lunch).earliest(), Required.value(lunch).duration()));
            lane.departure = base; lane.cursor = base;
        }
        long reached = Math.addExact(lane.cursor, RouteTimeline.nanos(travel));
        if (lunchBefore) {
            if (!lane.lunch(reached, Required.value(lunch))) return false;
            reached = Math.addExact(lane.lunchAt, Required.value(lunch).duration());
        }
        long arrival = Math.max(reached, windowStart);
        if (arrival >= windowEnd) return false;
        lane.cursor = Math.addExact(arrival, duration);
        if (lane.cursor > block.end()) return false;
        lane.waiting += RouteTimeline.minutes(arrival - reached);
        long deadline = buffered ? windowEnd - reserve.nanos(windowEnd - windowStart) : windowEnd;
        if (arrival >= deadline) {
            lane.buffer = Math.addExact(lane.buffer, Math.addExact(RouteTimeline.seconds(arrival - deadline), 1));
            lane.slack = Math.min(lane.slack, lane.waiting);
        } else lane.slack = Math.min(lane.slack, RouteTimeline.minutes(deadline - 1 - arrival) + lane.waiting);
        if (withArrivals) { lane.arrivals.put(visit.getId(), arrival); lane.cumulativeWaiting.put(visit.getId(), lane.waiting); }
        List<long[]> stops = lane.stops; if (stops != null) stops.add(new long[]{arrival, lane.waiting, deadline, windowEnd});
        lane.drive += travel; lane.meters += leg.meters(); lane.previous = here;
        if (lane.at == LunchAt.AFTER && lane.index == index) {
            if (!lane.lunch(lane.cursor, Required.value(lunch))) return false;
            lane.cursor = Math.addExact(lane.lunchAt, Required.value(lunch).duration());
            if (lane.cursor > block.end()) return false;
        }
        return true;
    }

    /** The lane's timing returning after its last walked visit, or null where it has no lunch yet or does not fit. */
    private static @Nullable Timing finish(RoadMatrix roads, Instant origin, TechRoute.LunchClock lunch, Block block, long shiftEnd, int technician, Lane lane) {
        return finish(roads, origin, lunch, block, shiftEnd, technician, lane, Math.max(0, Math.min(lane.waiting, lane.slack)), lane.buffer);
    }
    private static @Nullable Timing finish(RoadMatrix roads, Instant origin, TechRoute.@Nullable LunchClock lunch, Block block, long shiftEnd, int technician, Lane lane, long delay, long buffer) {
        boolean inside = lane.at == LunchAt.BEFORE || lane.at == LunchAt.AFTER;
        if (inside && !lane.lunched) return null;
        RoadMatrix.Leg home = roads.home(lane.previous, technician);
        if (home == null) return null;
        long returned = Math.addExact(lane.cursor, RouteTimeline.nanos(home.bufferedMinutes()));
        if (returned > block.end()) return null;
        long actualDeparture = Math.addExact(lane.departure, RouteTimeline.nanos(delay));
        long start = 0;
        if (lunch == null) start = 0;
        else if (inside) start = Math.addExact(lane.lunchAt, RouteTimeline.nanos(Math.max(0, delay - lane.lunchWaiting)));
        else if (lane.at == LunchAt.START) start = lunch.earliest();
        else {
            start = Math.max(returned, lunch.earliest());
            if (start > lunch.latestStart()) return null;
        }
        Map<String, Instant> shifted;
        if (!lane.arrivals.isEmpty()) {
            shifted = new LinkedHashMap<>();
            for (var earliest : lane.arrivals.entrySet()) {
                long postponed = Math.max(0, delay - Required.value(lane.cumulativeWaiting.get(earliest.getKey())));
                shifted.put(Required.value(earliest.getKey()), RouteTimeline.instant(origin, Math.addExact(Required.value(earliest.getValue()), RouteTimeline.nanos(postponed))));
            }
        } else shifted = Required.value(Map.of());
        long unpaid = inside && lunch != null ? lunch.duration() / RouteTimeline.NANOS_PER_MINUTE : 0;
        return new Timing(RouteTimeline.minutes(returned - actualDeparture) - unpaid, Math.max(0, RouteTimeline.minutes(returned - Math.max(actualDeparture, shiftEnd))),
                lane.drive + home.bufferedMinutes(), lane.waiting - delay, lane.meters + home.meters(), buffer, shifted, new long[]{actualDeparture}, lunch == null ? NONE : new long[]{start});
    }

    /** Adds the timing to the cell unless one there dominates it, in arrival order so the earlier lane wins a tie. */
    private static void keep(List<Timing> cell, @Nullable Timing proposed, PlanFacts facts) {
        if (proposed == null) return;
        for (Timing timing : cell) if (dominates(Required.value(timing), proposed, facts)) return;
        cell.removeIf(timing -> dominates(proposed, Required.value(timing), facts)); cell.add(proposed);
    }

    private static Timing append(Timing first, Timing second) {
        Map<String, Instant> arrivals = new LinkedHashMap<>(first.arrivals()); arrivals.putAll(second.arrivals());
        return new Timing(first.paid() + second.paid(), first.overtime() + second.overtime(), first.drive() + second.drive(),
                first.waiting() + second.waiting(), first.meters() + second.meters(), Math.addExact(first.buffer(), second.buffer()), arrivals,
                concatenate(first.departures(), second.departures()), concatenate(first.lunch(), second.lunch()));
    }
    private static long[] concatenate(long[] first, long[] second) {
        if (second.length == 0) return first;
        if (first.length == 0) return second;
        long[] joined = Required.value(Arrays.copyOf(first, first.length + second.length));
        System.arraycopy(second, 0, joined, first.length, second.length);
        return joined;
    }
    private static Timing withLunch(Timing timing, long start) {
        return new Timing(timing.paid(), timing.overtime(), timing.drive(), timing.waiting(), timing.meters(), timing.buffer(), timing.arrivals(),
                timing.departures(), concatenate(timing.lunch(), new long[]{start}));
    }
    /** As {@link #within(TechRoute, Timing)}, noting a timing refused for its paid minutes alone while waiting is left to absorb. */
    private static boolean within(TechRoute route, Timing timing, boolean @Nullable [] refused) {
        if (within(route, timing)) return true;
        if (refused != null && timing.waiting() > 0 && timing.paid() > route.getMaxDailyMinutes() && timing.paid() - timing.waiting() <= route.getMaxDailyMinutes()) refused[0] = true;
        return false;
    }
    private static boolean within(TechRoute route, Timing timing) { return timing.paid() <= route.getMaxDailyMinutes() && timing.overtime() <= route.getMaxOvertimeMinutes(); }
    private static void retain(List<List<Timing>> states, int visits, Timing proposed, PlanFacts facts) {
        List<Timing> existing = Required.value(states.get(visits));
        for (Timing timing : existing) if (dominates(Required.value(timing), proposed, facts)) return;
        existing.removeIf(timing -> dominates(proposed, Required.value(timing), facts)); existing.add(proposed);
    }
    private static boolean dominates(Timing first, Timing second, PlanFacts facts) {
        return first.paid() <= second.paid() && first.overtime() <= second.overtime() && first.waiting() <= second.waiting()
                && first.buffer() <= second.buffer() && cost(first, second, facts) <= 0 && first.departures().length == second.departures().length
                && departures(first.departures(), second.departures()) <= 0 && departures(first.lunch(), second.lunch()) <= 0;
    }
    /** The score's order (DayScores): overtime, then buffer seconds, then cost, then the tie breaks, the earlier lunch last. */
    private static int compare(Timing first, Timing second, PlanFacts facts) {
        int order = Long.compare(first.overtime(), second.overtime());
        if (order == 0) order = Long.compare(first.buffer(), second.buffer());
        if (order == 0) order = cost(first, second, facts);
        if (order == 0) order = Long.compare(first.waiting(), second.waiting());
        if (order == 0) order = Long.compare(first.paid(), second.paid());
        if (order == 0) order = departures(first.departures(), second.departures());
        return order == 0 ? departures(first.lunch(), second.lunch()) : order;
    }
    private static int departures(long[] first, long[] second) {
        for (int index = 0; index < Math.min(first.length, second.length); index++) {
            int order = Long.compare(first[index], second[index]);
            if (order != 0) return order;
        }
        return Integer.compare(first.length, second.length);
    }
    /** The order of two timings' exact costs, on the revision's integer rates where they fit ({@link Monetary#compare}). */
    private static int cost(Timing first, Timing second, PlanFacts facts) {
        return Monetary.compare(first.paid(), first.overtime(), first.meters(), second.paid(), second.overtime(), second.meters(), facts.rates());
    }
}
