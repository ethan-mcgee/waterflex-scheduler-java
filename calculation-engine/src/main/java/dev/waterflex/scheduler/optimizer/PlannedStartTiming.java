package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Monetary;
import dev.waterflex.scheduler.Required;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One route timed at its visits' planned starts (spec 1.13.0 {@code keepPlannedStarts}), for a host that wants the lunch
 * placed around the arrivals it has already planned instead of the day timed again: no arrival moves. Each planned start
 * must lie in its visit's window, and each visit, start to end, inside one working interval; the visits of one interval
 * are one segment, as the timing search makes them. The technician leaves a segment's start point as late as reaches its
 * first stop in time, drives straight between stops (waiting where a planned start is later than the arrival) and goes
 * back straight after the last stop.
 *
 * <p>The lunch is taken in the segment of the working interval holding its window, at a place its order allows: the
 * start point before leaving, at a customer after the job (lunch then drive) or on arrival before it (drive then lunch),
 * or the end point after returning. At each place it starts as early as it may, except before a segment's first job,
 * where it ends as that job starts (or starts at its latest start) so the technician leaves as late as possible. Places
 * are ranked as the evaluator ranks timings: overtime, cost, waiting, paid minutes, departure, then the earlier lunch.
 * Buffer use is not compared, since fixed arrivals give every place the same. A route with no place that holds the
 * lunch, or with a planned start that cannot be kept, has no timing.
 */
final class PlannedStartTiming {
    /** The route's timing; {@code lunch} is its lunch start, null exactly when the technician-day has no lunch. */
    record Timed(long paid, long overtime, long drive, long waiting, long meters, long buffer,
                 Map<String, Instant> arrivals, List<RouteEvaluator.WorkingSegment> segments, @Nullable Instant lunch) { }

    /** Where a segment takes its lunch, as {@link RouteEvaluator}'s walks name the places. */
    private enum LunchAt { NONE, START, BEFORE, AFTER, END }
    /** One visit at its planned start, with the leg into it from the stop before (the start point for a segment's first). */
    private record Stop(PlanVisit visit, Instant start, Instant end, long travel, long meters) { }
    /** One working interval's visits in sequence, with the leg back to the end point after the last. */
    private record Segment(int interval, RouteEvaluator.Work work, List<Stop> stops, long homeTravel, long homeMeters) { }
    /** A segment timed with its lunch place; {@code lunch} is the lunch start, null for a segment that takes none. */
    private record Option(Instant departure, Instant returned, long paid, long overtime, long drive, long waiting, long meters, @Nullable Instant lunch) { }

    private PlannedStartTiming() { }

    /** The route at its planned starts, or null where a start cannot be kept or no place holds the lunch. */
    static @Nullable Timed time(DayPlan plan, TechRoute route) { return time(plan, route, route.getLunch()); }

    /** The route at its planned starts with {@code lunch} in place of its own (null for none), to tell why a route fails. */
    static @Nullable Timed time(DayPlan plan, TechRoute route, TechRoute.@Nullable Lunch lunch) {
        List<RouteEvaluator.Work> intervals = RouteEvaluator.workingIntervals(route);
        int lunchInterval = lunchInterval(intervals, lunch);
        List<Segment> segments = segments(plan, route, intervals);
        if (segments == null) return null;
        // Every segment but the lunch interval's has one timing, so only that segment's places are compared.
        List<Option> fixed = new ArrayList<>();
        List<Option> places = new ArrayList<>();
        int varying = -1;
        for (int position = 0; position < segments.size(); position++) {
            Segment segment = Required.value(segments.get(position));
            if (lunch != null && segment.interval() == lunchInterval) {
                varying = position;
                LunchAt atCustomer = lunch.order().beforeTheDrive() ? LunchAt.AFTER : LunchAt.BEFORE;
                addIfTimed(places, walk(route, segment, lunch, LunchAt.START, -1));
                for (int index = 0; index < segment.stops().size(); index++) addIfTimed(places, walk(route, segment, lunch, atCustomer, index));
                addIfTimed(places, walk(route, segment, lunch, LunchAt.END, -1));
                if (places.isEmpty()) return null;
                fixed.add(Required.value(places.getFirst()));
            } else {
                Option only = walk(route, segment, null, LunchAt.NONE, -1);
                if (only == null) return null;
                fixed.add(only);
            }
        }
        if (varying < 0) return allowed(route, fixed) ? timed(plan, segments, fixed, lunch, varying) : null;
        @Nullable List<Option> best = null;
        for (Option place : places) {
            List<Option> chosen = new ArrayList<>(fixed);
            chosen.set(varying, place);
            if (!allowed(route, chosen) || (best != null && compare(plan, chosen, best, varying) >= 0)) continue;
            best = chosen;
        }
        return best == null ? null : timed(plan, segments, best, lunch, varying);
    }

    private static void addIfTimed(List<Option> places, @Nullable Option option) { if (option != null) places.add(option); }

    /** The index of the working interval holding the whole lunch window, or -1 without a lunch. */
    private static int lunchInterval(List<RouteEvaluator.Work> intervals, TechRoute.@Nullable Lunch lunch) {
        if (lunch == null) return -1;
        for (int index = 0; index < intervals.size(); index++) {
            RouteEvaluator.Work work = Required.value(intervals.get(index));
            if (!work.start().isAfter(lunch.earliestStart()) && !lunch.latestEnd().isAfter(work.end())) return index;
        }
        throw new IllegalArgumentException("lunch window must lie inside one working interval");
    }

    /**
     * The route's visits at their planned starts, grouped by the working interval holding each, or null where a start is
     * outside its window, a visit fits no interval, the intervals run backwards or a leg has no road.
     */
    private static @Nullable List<Segment> segments(DayPlan plan, TechRoute route, List<RouteEvaluator.Work> intervals) {
        List<Segment> segments = new ArrayList<>();
        List<Stop> stops = new ArrayList<>();
        int current = -1;
        String previous = route.getId();
        for (PlanVisit visit : route.getVisits()) {
            Instant start = Required.value(visit.getOriginalPlannedStart(), "planned start for " + visit.getId());
            if (start.isBefore(visit.getWindowStart()) || !start.isBefore(visit.getWindowEnd())) return null;
            Instant end = Required.value(start.plus(Duration.ofMinutes(visit.getDurationMinutes())));
            int interval = holding(intervals, start, end);
            if (interval < 0 || interval < current) return null;
            if (interval != current && !stops.isEmpty()) {
                Segment closed = close(plan, route, intervals, current, stops, previous);
                if (closed == null) return null;
                segments.add(closed);
                stops = new ArrayList<>();
                previous = route.getId();
            }
            current = interval;
            DayPlan.RoadLeg road = plan.getMatrix().get(previous + ">" + visit.getId());
            if (road == null) return null;
            stops.add(new Stop(visit, start, end, RouteEvaluator.travel(plan, road), road.meters()));
            previous = visit.getId();
        }
        if (!stops.isEmpty()) {
            Segment closed = close(plan, route, intervals, current, stops, previous);
            if (closed == null) return null;
            segments.add(closed);
        }
        return segments;
    }

    private static @Nullable Segment close(DayPlan plan, TechRoute route, List<RouteEvaluator.Work> intervals, int interval, List<Stop> stops, String last) {
        DayPlan.RoadLeg home = plan.getMatrix().get(last + ">" + route.getId() + ":return");
        if (home == null) return null;
        return new Segment(interval, Required.value(intervals.get(interval)), Required.value(List.copyOf(stops)), RouteEvaluator.travel(plan, home), home.meters());
    }

    /** The working interval holding the whole visit, or -1. */
    private static int holding(List<RouteEvaluator.Work> intervals, Instant start, Instant end) {
        for (int index = 0; index < intervals.size(); index++) {
            RouteEvaluator.Work work = Required.value(intervals.get(index));
            if (!work.start().isAfter(start) && !end.isAfter(work.end())) return index;
        }
        return -1;
    }

    /**
     * The segment with its lunch at {@code at} (beside the segment's stop {@code index} at a customer), or null where the
     * planned starts, the working interval or the lunch window do not allow it. {@code lunch} is null exactly for NONE.
     */
    private static @Nullable Option walk(TechRoute route, Segment segment, TechRoute.@Nullable Lunch lunch, LunchAt at, int index) {
        List<Stop> stops = segment.stops();
        Stop first = Required.value(stops.getFirst());
        Duration length = lunch == null ? Duration.ZERO : Required.value(Duration.ofMinutes(lunch.durationMinutes()));
        @Nullable Instant lunchStart = null;
        long waiting = 0, drive = segment.homeTravel(), meters = segment.homeMeters();
        Instant departure;
        if (at == LunchAt.BEFORE && index == 0) {
            // Drive then lunch at the first customer: the lunch ends as the job starts, or starts at its latest start,
            // and the technician leaves to reach it then.
            TechRoute.Lunch known = Required.value(lunch);
            Instant latest = earlier(known.latestStart(), Required.value(first.start().minus(length)));
            if (latest.isBefore(known.earliestStart())) return null;
            lunchStart = latest;
            departure = Required.value(latest.minus(Duration.ofMinutes(first.travel())));
            waiting += Duration.between(latest.plus(length), first.start()).toMinutes();
        } else departure = Required.value(first.start().minus(Duration.ofMinutes(first.travel())));
        if (departure.isBefore(segment.work().start())) return null;
        if (at == LunchAt.START) {
            TechRoute.Lunch known = Required.value(lunch);
            lunchStart = known.earliestStart();
            if (known.earliestStart().plus(length).isAfter(departure)) return null;
        }
        drive += first.travel(); meters = Math.addExact(meters, first.meters());
        for (int position = 1; position < stops.size(); position++) {
            Stop before = Required.value(stops.get(position - 1)), stop = Required.value(stops.get(position));
            Instant free = before.end();
            if (at == LunchAt.AFTER && index == position - 1) {
                TechRoute.Lunch known = Required.value(lunch);
                Instant taken = later(free, known.earliestStart());
                if (taken.isAfter(known.latestStart())) return null;
                lunchStart = taken;
                waiting += Duration.between(free, taken).toMinutes();
                free = Required.value(taken.plus(length));
            }
            Instant reached = Required.value(free.plus(Duration.ofMinutes(stop.travel())));
            if (at == LunchAt.BEFORE && index == position) {
                TechRoute.Lunch known = Required.value(lunch);
                Instant taken = later(reached, known.earliestStart());
                if (taken.isAfter(known.latestStart())) return null;
                lunchStart = taken;
                waiting += Duration.between(reached, taken).toMinutes();
                reached = Required.value(taken.plus(length));
            }
            if (reached.isAfter(stop.start())) return null;
            waiting += Duration.between(reached, stop.start()).toMinutes();
            drive += stop.travel(); meters = Math.addExact(meters, stop.meters());
        }
        Instant free = Required.value(stops.getLast()).end();
        if (at == LunchAt.AFTER && index == stops.size() - 1) {
            TechRoute.Lunch known = Required.value(lunch);
            Instant taken = later(free, known.earliestStart());
            if (taken.isAfter(known.latestStart())) return null;
            lunchStart = taken;
            waiting += Duration.between(free, taken).toMinutes();
            free = Required.value(taken.plus(length));
        }
        Instant returned = Required.value(free.plus(Duration.ofMinutes(segment.homeTravel())));
        if (returned.isAfter(segment.work().end())) return null;
        if (at == LunchAt.END) {
            TechRoute.Lunch known = Required.value(lunch);
            Instant taken = later(returned, known.earliestStart());
            if (taken.isAfter(known.latestStart())) return null;
            lunchStart = taken;
        }
        long unpaid = at == LunchAt.BEFORE || at == LunchAt.AFTER ? Required.value(lunch).durationMinutes() : 0;
        long paid = Duration.between(departure, returned).toMinutes() - unpaid;
        long overtime = Math.max(0, Duration.between(later(departure, route.getShiftEnd()), returned).toMinutes());
        return new Option(departure, returned, paid, overtime, drive, waiting, meters, lunchStart);
    }

    private static boolean allowed(TechRoute route, List<Option> chosen) {
        long paid = 0, overtime = 0;
        for (Option option : chosen) { paid = Math.addExact(paid, option.paid()); overtime = Math.addExact(overtime, option.overtime()); }
        return paid <= route.getMaxDailyMinutes() && overtime <= route.getMaxOvertimeMinutes();
    }

    /** The evaluator's order on two timings that differ only in segment {@code varying}: the score, then the tie breaks. */
    private static int compare(DayPlan plan, List<Option> first, List<Option> second, int varying) {
        long[] left = totals(first), right = totals(second);
        int order = Long.compare(left[1], right[1]);
        if (order == 0) order = cost(plan, left).compareTo(cost(plan, right));
        if (order == 0) order = Long.compare(left[3], right[3]);
        if (order == 0) order = Long.compare(left[0], right[0]);
        Option one = Required.value(first.get(varying)), other = Required.value(second.get(varying));
        if (order == 0) order = one.departure().compareTo(other.departure());
        if (order == 0) order = Required.value(one.lunch()).compareTo(Required.value(other.lunch()));
        return order;
    }
    /** Paid, overtime, meters and waiting minutes summed over the segments. */
    private static long[] totals(List<Option> chosen) {
        long[] totals = new long[4];
        for (Option option : chosen) {
            totals[0] = Math.addExact(totals[0], option.paid()); totals[1] = Math.addExact(totals[1], option.overtime());
            totals[2] = Math.addExact(totals[2], option.meters()); totals[3] = Math.addExact(totals[3], option.waiting());
        }
        return totals;
    }
    private static BigDecimal cost(DayPlan plan, long[] totals) {
        return Monetary.numerator(totals[0], totals[1], totals[2], plan.getRegularHourly(), plan.getOvertimeHourly(), plan.getMileagePerMile());
    }

    private static Timed timed(DayPlan plan, List<Segment> segments, List<Option> chosen, TechRoute.@Nullable Lunch lunch, int varying) {
        Map<String, Instant> arrivals = new LinkedHashMap<>();
        List<RouteEvaluator.WorkingSegment> working = new ArrayList<>();
        long paid = 0, overtime = 0, drive = 0, waiting = 0, meters = 0, buffer = 0;
        for (int position = 0; position < segments.size(); position++) {
            Segment segment = Required.value(segments.get(position));
            Option option = Required.value(chosen.get(position));
            List<String> ids = new ArrayList<>();
            for (Stop stop : segment.stops()) {
                arrivals.put(stop.visit().getId(), stop.start()); ids.add(stop.visit().getId());
                buffer = Math.addExact(buffer, RouteEvaluator.bufferSeconds(plan.getArrivalBuffer(), stop.visit(), stop.start()));
            }
            working.add(new RouteEvaluator.WorkingSegment(option.departure(), option.returned(), ids));
            paid = Math.addExact(paid, option.paid()); overtime = Math.addExact(overtime, option.overtime());
            drive = Math.addExact(drive, option.drive()); waiting = Math.addExact(waiting, option.waiting()); meters = Math.addExact(meters, option.meters());
        }
        // A route with no segment in the lunch's interval takes the lunch at its earliest start, wherever the technician is.
        @Nullable Instant lunchStart = null;
        if (lunch != null) lunchStart = varying >= 0 ? Required.value(Required.value(chosen.get(varying)).lunch()) : lunch.earliestStart();
        return new Timed(paid, overtime, drive, waiting, meters, buffer, Required.value(Map.copyOf(arrivals)), Required.value(List.copyOf(working)), lunchStart);
    }

    private static Instant later(Instant a, Instant b) { return a.isAfter(b) ? a : b; }
    private static Instant earlier(Instant a, Instant b) { return a.isBefore(b) ? a : b; }
}
