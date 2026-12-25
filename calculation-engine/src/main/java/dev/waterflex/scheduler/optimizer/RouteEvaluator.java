package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.Monetary;
import dev.waterflex.scheduler.SearchDeadline;
import org.jspecify.annotations.Nullable;

import java.time.Duration;
import java.time.Instant;
import java.util.*;

/** Independently recomputes route timing, coverage, qualifications, limits, and cost. */
public final class RouteEvaluator {
    /**
     * {@code bufferSeconds} is the late-arrival buffer the final arrivals use ({@link PlanFacts.ArrivalBuffer}), read from
     * the arrival instants themselves rather than from the search that placed them.
     */
    /**
     * {@code lunches} holds each feasible route's lunch start by technician, for the routes whose day has a lunch; a
     * route whose lunch interval has no working segment takes it at the earliest start, wherever the technician is.
     */
    /**
     * {@code unheld} names, by technician, each route that does not hold on its own, with the reason; it is filled only
     * when the routes were kept at their planned starts, and is otherwise empty. {@code coverageHolds} is false when a
     * visit is repeated or, where coverage is required, left off every route: a failure of the day, not of one route.
     */
    public record Result(boolean feasible, long costCents, Map<String, Instant> arrivals,
                         long paidMinutes, long overtimeMinutes, long driveMinutes, long waitingMinutes, long meters, long bufferSeconds,
                         Map<String, List<WorkingSegment>> segments, Map<String, Instant> lunches, Map<String, UnheldReason> unheld, boolean coverageHolds) {
        /** A result that names no unheld route, for evaluations that time the routes again. */
        public Result(boolean feasible, long costCents, Map<String, Instant> arrivals,
                      long paidMinutes, long overtimeMinutes, long driveMinutes, long waitingMinutes, long meters, long bufferSeconds,
                      Map<String, List<WorkingSegment>> segments, Map<String, Instant> lunches) {
            this(feasible, costCents, arrivals, paidMinutes, overtimeMinutes, driveMinutes, waitingMinutes, meters, bufferSeconds, segments, lunches,
                    Required.value(Map.of()), true);
        }
        public Result {
            unheld=Required.value(Map.copyOf(unheld));
            if (feasible && (!unheld.isEmpty() || !coverageHolds)) throw new IllegalArgumentException("A feasible result has every route and visit holding");
            arrivals=Required.value(Map.copyOf(arrivals)); lunches=Required.value(Map.copyOf(lunches)); Map<String,List<WorkingSegment>> copy=new TreeMap<>();
            segments.forEach((id,values) -> copy.put(Required.value(id),Required.value(List.copyOf(values)))); segments=Required.value(Map.copyOf(copy));
            if (costCents < 0 || paidMinutes < 0 || overtimeMinutes < 0 || driveMinutes < 0 || waitingMinutes < 0 || meters < 0 || bufferSeconds < 0) throw new IllegalArgumentException("Invalid route resource metrics");
        }
        /**
         * The paid minutes of one route that holds: from leaving to returning in each of its segments, without a lunch
         * taken in between. Over all routes they add up to {@link #paidMinutes()}.
         */
        public long paidMinutes(TechRoute route) {
            TechRoute.Lunch rule = route.getLunch();
            Instant lunch = lunches.get(route.getId());
            long paid = 0;
            for (WorkingSegment segment : Required.value(segments.get(route.getId()), "segments of " + route.getId())) {
                paid = Math.addExact(paid, Duration.between(segment.departure(), segment.returnedAt()).toMinutes());
                if (rule != null && lunch != null && lunch.isBefore(segment.returnedAt()) && segment.departure().isBefore(lunch.plus(Duration.ofMinutes(rule.durationMinutes()))))
                    paid -= rule.durationMinutes();
            }
            return paid;
        }
    }
    /** The buffer seconds an arrival at {@code arrival} uses: whole seconds at or past the visit's deadline, plus one. */
    public static long bufferSeconds(PlanFacts.ArrivalBuffer buffer, PlanVisit visit, Instant arrival) {
        Instant deadline = buffer.deadline(visit.getWindowStart(), visit.getWindowEnd());
        return arrival.isBefore(deadline) ? 0 : Math.addExact(Duration.between(deadline, arrival).getSeconds(), 1);
    }
    private static long bufferSeconds(PlanFacts.ArrivalBuffer buffer, List<PlanVisit> visits, Map<String, Instant> arrivals) {
        long total = 0;
        for (PlanVisit visit : visits) {
            Instant arrival = arrivals.get(visit.getId());
            if (arrival != null) total = Math.addExact(total, bufferSeconds(buffer, visit, arrival));
        }
        return total;
    }
    public record WorkingSegment(Instant departure, Instant returnedAt, List<String> visitIds) {
        public WorkingSegment { Required.value(departure); Required.value(returnedAt); visitIds=Required.value(List.copyOf(visitIds));
            if (departure.isAfter(returnedAt)) throw new IllegalArgumentException("Invalid working segment"); }
    }
    private record Segment(String previous, Instant departure, Instant done) { }
    private record Timing(PlanVisit visit, Instant arrival, long waitingBefore) { }
    /** A working interval: the shift to the overtime limit, absences removed. */
    record Work(Instant start, Instant end) { }
    /** Why a route kept at its planned starts does not hold on its own. */
    public enum UnheldReason {
        /** The planned starts hold without the lunch, but no place the lunch order allows holds it. */
        NO_ROOM_FOR_LUNCH,
        /** A planned start cannot be kept: outside its window, unreachable in sequence, or outside the working intervals or limits. */
        PLANNED_STARTS_NOT_KEPT,
        /** The technician is not qualified for one of the route's visits. */
        NOT_QUALIFIED
    }
    /** {@code reason} is why the route does not hold, for a route kept at its planned starts; null otherwise. */
    private record RouteResult(boolean feasible, long paid, long overtime, long drive, long waiting, long meters, long buffer, @Nullable UnheldReason reason) {
        RouteResult(boolean feasible, long paid, long overtime, long drive, long waiting, long meters, long buffer) {
            this(feasible, paid, overtime, drive, waiting, meters, buffer, null);
        }
    }
    private RouteEvaluator() { }

    public static Result evaluate(DayPlan plan) {
        return evaluate(plan, true);
    }
    /** Validates served work independently; callers must inspect unresolved demand separately. */
    public static Result evaluateAssigned(DayPlan plan) {
        return evaluate(plan, false);
    }
    /**
     * Validates every route at its visits' planned starts instead of timing it again ({@link PlannedStartTiming}): no
     * arrival moves, and the lunch goes in the best place the planned starts leave for it. A route whose planned starts
     * cannot be kept, or that leaves the lunch no place, is not feasible.
     */
    public static Result evaluateAtPlannedStarts(DayPlan plan) {
        return evaluate(plan, true, true);
    }
    private static Result evaluate(DayPlan plan, boolean requireCoverage) {
        return evaluate(plan, requireCoverage, false);
    }
    private static Result evaluate(DayPlan plan, boolean requireCoverage, boolean atPlannedStarts) {
        plan.getFacts().validateEntities(plan, false);
        Set<String> expected = new HashSet<>();
        boolean feasible = true;
        for (PlanVisit visit : plan.getVisits()) if (!expected.add(visit.getId())) feasible = false;
        Set<String> seen = new HashSet<>();
        Map<String, Instant> arrivals = new HashMap<>();
        long paid = 0, overtime = 0, drive = 0, waiting = 0, meters = 0, buffer = 0;
        Map<String, List<WorkingSegment>> segments = new LinkedHashMap<>();
        Map<String, Instant> lunches = new HashMap<>();
        Map<String, UnheldReason> unheld = new HashMap<>();
        boolean coverage = feasible;
        for (TechRoute route : plan.getRoutes()) {
            for (PlanVisit visit : route.getVisits())
                if (!seen.add(visit.getId()) || !expected.contains(visit.getId())) coverage = false;
            List<WorkingSegment> routeSegments = new ArrayList<>();
            RouteResult result = atPlannedStarts ? validateAtPlannedStarts(plan, route, arrivals, routeSegments, lunches)
                    : validateRoute(plan, route, arrivals, routeSegments, lunches);
            segments.put(route.getId(), Required.value(List.copyOf(routeSegments)));
            feasible &= result.feasible();
            UnheldReason reason = result.reason();
            if (reason != null) unheld.put(route.getId(), reason);
            paid = Math.addExact(paid, result.paid()); overtime = Math.addExact(overtime, result.overtime()); drive += result.drive();
            waiting += result.waiting(); meters = Math.addExact(meters, result.meters()); buffer = Math.addExact(buffer, result.buffer());
        }
        coverage &= !requireCoverage || seen.equals(expected);
        feasible &= coverage && arrivals.keySet().equals(seen);
        long cents = Monetary.cents(paid, overtime, meters, plan.getRegularHourly(), plan.getOvertimeHourly(), plan.getMileagePerMile());
        return new Result(feasible, cents, Required.value(Map.copyOf(arrivals)), paid, overtime, drive, waiting, meters, buffer, Required.value(Map.copyOf(segments)), lunches,
                unheld, coverage);
    }

    private static RouteResult validateRoute(DayPlan plan, TechRoute route, Map<String, Instant> arrivals, List<WorkingSegment> segments,
            Map<String, Instant> lunches) {
        TimingValidation validation = new TimingValidation(plan, route);
        Placement timing = validation.solve();
        if (timing == null) {
            RouteResult incomplete = infeasibleRoute(plan, route, arrivals, segments);
            return new RouteResult(false, incomplete.paid(), incomplete.overtime(), incomplete.drive(), incomplete.waiting(), incomplete.meters(), incomplete.buffer());
        }
        arrivals.putAll(timing.arrivals()); segments.addAll(timing.segments());
        Instant lunch = validation.effectiveLunch(timing, validation.intervals.size());
        if (lunch != null) lunches.put(route.getId(), lunch);
        boolean qualified = route.getVisits().stream().allMatch(visit -> route.getQualifiedServiceIds().contains(visit.getServiceId()));
        return new RouteResult(qualified, timing.paid(), timing.overtime(), timing.drive(), timing.waiting(), timing.meters(), timing.buffer());
    }

    /**
     * The route at its planned starts, with the reason it does not hold when it does not. One whose starts cannot be
     * kept reads the same diagnostic resources as an infeasible route timed again, so an infeasible evaluation reports
     * the same cost either way. A route that holds without its lunch but not with it has no room for the lunch.
     */
    private static RouteResult validateAtPlannedStarts(DayPlan plan, TechRoute route, Map<String, Instant> arrivals, List<WorkingSegment> segments,
            Map<String, Instant> lunches) {
        PlannedStartTiming.Timed timing = PlannedStartTiming.time(plan, route);
        if (timing == null) {
            UnheldReason reason = route.getLunch() != null && PlannedStartTiming.time(plan, route, null) != null
                    ? UnheldReason.NO_ROOM_FOR_LUNCH : UnheldReason.PLANNED_STARTS_NOT_KEPT;
            RouteResult incomplete = infeasibleRoute(plan, route, arrivals, segments);
            return new RouteResult(false, incomplete.paid(), incomplete.overtime(), incomplete.drive(), incomplete.waiting(), incomplete.meters(), incomplete.buffer(), reason);
        }
        arrivals.putAll(timing.arrivals()); segments.addAll(timing.segments());
        Instant lunch = timing.lunch();
        if (lunch != null) lunches.put(route.getId(), lunch);
        boolean qualified = route.getVisits().stream().allMatch(visit -> route.getQualifiedServiceIds().contains(visit.getServiceId()));
        return new RouteResult(qualified, timing.paid(), timing.overtime(), timing.drive(), timing.waiting(), timing.meters(), timing.buffer(),
                qualified ? null : UnheldReason.NOT_QUALIFIED);
    }

    /** {@code lunch} is the lunch start this placement's segments took, or null where none of them holds the lunch. */
    private record Placement(long paid, long overtime, long drive, long waiting, long meters, long buffer,
            Map<String, Instant> arrivals, List<WorkingSegment> segments, @Nullable Instant lunch) { }
    /**
     * Where a segment takes its lunch: at the start point before leaving, before or after one visit's job, or back at
     * the end point. Both orders allow START and END; at a customer, lunch then drive allows AFTER and drive then lunch
     * allows BEFORE.
     */
    private enum LunchAt { START, BEFORE, AFTER, END }
    /**
     * One stop of a segment as the validator walks it: a visit, or the lunch (no visit). {@code travel} and
     * {@code meters} are the leg into it, zero for a lunch at the previous stop and for a job after a lunch at its own place.
     */
    private record Stop(@Nullable PlanVisit visit, long travel, long meters, Instant opens, long minutes) { }
    private record Prefix(int interval, int nextVisit) { }
    private record Choice(int interval, int first, int end) { }

    /** Independent enumeration with resource dominance; scoring uses a separate forward dynamic program. */
    private static final class TimingValidation {
        final DayPlan plan;
        final TechRoute route;
        final List<Work> intervals;
        /** The day's lunch and the index of the working interval holding its whole window, or null and -1 without one. */
        final TechRoute.@Nullable Lunch lunch;
        final int lunchInterval;
        final Map<Choice, List<Placement>> choices = new HashMap<>();
        final Map<Prefix, List<Placement>> visited = new HashMap<>();
        @Nullable Placement best;
        /** Whether a placement was refused for its paid minutes with waiting left, and whether later departures may now spend buffer. */
        boolean refused, spending;
        TimingValidation(DayPlan plan, TechRoute route) {
            this.plan = plan; this.route = route; intervals = workingIntervals(route); lunch = route.getLunch();
            int holding = -1;
            TechRoute.Lunch known = lunch;
            if (known != null) for (int index = 0; index < intervals.size(); index++) {
                Work work = Required.value(intervals.get(index));
                if (!work.start().isAfter(known.earliestStart()) && !known.latestEnd().isAfter(work.end())) { holding = index; break; }
            }
            if (known != null && holding < 0) throw new IllegalArgumentException("lunch window must lie inside one working interval");
            lunchInterval = holding;
        }
        /**
         * The lunch start a placement reports once it has passed {@code interval} working intervals: its own, or the
         * earliest start when the lunch interval went by without a segment. Null before the lunch interval, and always
         * for a day without a lunch.
         */
        @Nullable Instant effectiveLunch(Placement value, int interval) {
            TechRoute.Lunch known = lunch;
            if (known == null || interval <= lunchInterval) return null;
            Instant placed = value.lunch();
            return placed != null ? placed : known.earliestStart();
        }

        @Nullable Placement solve() {
            Placement usual = attempt();
            if (!refused || plan.getArrivalBuffer().none()) return usual;
            spending = true; best = null; choices.clear(); visited.clear();
            return attempt();
        }
        @Nullable Placement attempt() {
            Placement empty = new Placement(0, 0, 0, 0, 0, 0, Required.value(Map.of()), Required.value(List.of()), null);
            if (route.getVisits().isEmpty()) return empty;
            if (intervals.size() == 1) {
                @Nullable Placement single = null;
                for (Placement each : place(0, 0, route.getVisits().size())) {
                    Placement option = Required.value(each);
                    if (allowed(option) && (single == null || compare(option, single, 1) < 0)) single = option;
                }
                return single;
            }
            explore(0, 0, empty);
            return best;
        }

        void explore(int interval, int next, Placement prefix) {
            SearchDeadline.checkpoint();
            if (next == route.getVisits().size()) {
                Placement current = best;
                if (current == null || compare(prefix, current, intervals.size()) < 0) best = prefix;
                return;
            }
            Prefix key = new Prefix(interval, next);
            List<Placement> prior = visited.computeIfAbsent(key, _ -> new ArrayList<>());
            for (Placement value : prior) if (dominates(Required.value(value), prefix, interval)) return;
            prior.removeIf(value -> dominates(prefix, Required.value(value), interval)); prior.add(prefix);
            for (int block = interval; block < intervals.size(); block++) for (int end = next + 1; end <= route.getVisits().size(); end++) {
                SearchDeadline.checkpoint();
                Choice choice = new Choice(block, next, end);
                List<Placement> cached = choices.get(choice);
                if (cached == null) { cached = place(block, next, end); choices.put(choice, cached); }
                for (Placement segment : cached) {
                    Map<String, Instant> arrivals = new LinkedHashMap<>(prefix.arrivals()); arrivals.putAll(segment.arrivals());
                    List<WorkingSegment> segments = new ArrayList<>(prefix.segments()); segments.addAll(segment.segments());
                    Instant lunchStart = segment.lunch() != null ? segment.lunch() : prefix.lunch();
                    Placement combined = new Placement(prefix.paid() + segment.paid(), prefix.overtime() + segment.overtime(), prefix.drive() + segment.drive(),
                            prefix.waiting() + segment.waiting(), prefix.meters() + segment.meters(), Math.addExact(prefix.buffer(), segment.buffer()), arrivals, segments, lunchStart);
                    if (allowed(combined)) explore(block + 1, end, combined);
                }
            }
        }

        /**
         * The timings of visits {@code first} to {@code end} (exclusive) as one segment of this working interval, empty
         * where none fits. Outside the lunch interval there is one. In it every place the lunch order allows is walked on
         * its own (at the start point, after each visit's job for lunch then drive or before it for drive then lunch, at
         * the end point) and the timings no other
         * dominates are kept, in that order: they share every leg, but may trade overtime against paid time, so the best
         * one can break a daily limit that another keeps.
         */
        List<Placement> place(int interval, int first, int end) {
            Work work = Required.value(intervals.get(interval));
            TechRoute.Lunch known = interval == lunchInterval ? lunch : null;
            if (known == null) {
                return walk(work, first, end, null, LunchAt.END, -1);
            }
            LunchAt atCustomer = known.order().beforeTheDrive() ? LunchAt.AFTER : LunchAt.BEFORE;
            List<Placement> candidates = new ArrayList<>();
            candidates.addAll(walk(work, first, end, known, LunchAt.START, -1));
            for (int index = first; index < end; index++) candidates.addAll(walk(work, first, end, known, atCustomer, index));
            candidates.addAll(walk(work, first, end, known, LunchAt.END, -1));
            List<Placement> kept = new ArrayList<>();
            for (Placement each : candidates) {
                Placement candidate = Required.value(each);
                boolean dominated = false;
                for (Placement other : kept) if (dominates(Required.value(other), candidate, interval + 1)) { dominated = true; break; }
                if (dominated) continue;
                kept.removeIf(other -> dominates(candidate, Required.value(other), interval + 1)); kept.add(candidate);
            }
            return kept;
        }

        /**
         * One segment walked as early as possible from its earliest sensible departure, then the departure delayed to
         * absorb waiting without moving the return or pushing any stop past its bound: a visit past its buffer deadline,
         * the lunch past its latest start. Without {@code known} it is the segment without a lunch; with it the lunch is
         * taken where {@code at} and {@code index} say, or the walk returns null where it cannot be.
         */
        List<Placement> walk(Work work, int first, int end, TechRoute.@Nullable Lunch known, LunchAt at, int index) {
            List<Stop> stops = new ArrayList<>();
            for (int position = first; position < end; position++) {
                PlanVisit visit = Required.value(route.getVisits().get(position));
                String previous = position == first ? route.getId() : route.getVisits().get(position - 1).getId();
                DayPlan.RoadLeg road = plan.getMatrix().get(previous + ">" + visit.getId());
                if (road == null) return Required.value(List.of());
                long minutes = travel(plan, road);
                if (known != null && at == LunchAt.BEFORE && position == index) {
                    stops.add(new Stop(null, minutes, road.meters(), known.earliestStart(), known.durationMinutes()));
                    stops.add(new Stop(visit, 0, 0, visit.getWindowStart(), visit.getDurationMinutes()));
                } else stops.add(new Stop(visit, minutes, road.meters(), visit.getWindowStart(), visit.getDurationMinutes()));
                if (known != null && at == LunchAt.AFTER && position == index) {
                    stops.add(new Stop(null, 0, 0, known.earliestStart(), known.durationMinutes()));
                }
            }
            PlanVisit last = Required.value(route.getVisits().get(end - 1));
            DayPlan.RoadLeg home = plan.getMatrix().get(last.getId() + ">" + route.getId() + ":return");
            if (home == null) return Required.value(List.of());
            Stop initial = Required.value(stops.getFirst());
            Instant departure = latest(work.start(), Required.value(initial.opens().minus(Duration.ofMinutes(initial.travel()))));
            if (known != null && at == LunchAt.START) departure = latest(departure, Required.value(known.earliestStart().plus(Duration.ofMinutes(known.durationMinutes()))));
            Instant clock = departure;
            List<Instant> earliest = new ArrayList<>(); List<Long> waits = new ArrayList<>(); List<String> ids = new ArrayList<>();
            long driving = 0, waiting = 0, meters = 0;
            for (Stop stop : stops) {
                Instant reached = Required.value(clock.plus(Duration.ofMinutes(stop.travel())));
                Instant arrival = latest(reached, stop.opens());
                PlanVisit visit = stop.visit();
                if (visit != null ? !arrival.isBefore(visit.getWindowEnd()) : arrival.isAfter(Required.value(known).latestStart())) return Required.value(List.of());
                clock = Required.value(arrival.plus(Duration.ofMinutes(stop.minutes())));
                if (clock.isAfter(work.end())) return Required.value(List.of());
                waiting += Duration.between(reached, arrival).toMinutes();
                driving += stop.travel(); meters = Math.addExact(meters, stop.meters()); earliest.add(arrival); waits.add(waiting);
                if (visit != null) ids.add(visit.getId());
            }
            Instant returned = Required.value(clock.plus(Duration.ofMinutes(travel(plan, home))));
            if (returned.isAfter(work.end())) return Required.value(List.of());
            if (known != null && at == LunchAt.END && latest(returned, known.earliestStart()).isAfter(known.latestStart())) return Required.value(List.of());
            // Backward latest-arrival bounds independently constrain the departure shift. A visit's bound is its buffer
            // deadline less one nanosecond (the window end without a buffer), or its earliest arrival when that is
            // already at or past the deadline: delaying the departure must never add late-arrival buffer seconds. The
            // lunch's bound is its latest start, which it may reach.
            PlanFacts.ArrivalBuffer reserve = plan.getArrivalBuffer();
            Stop closing = Required.value(stops.getLast());
            Instant latestArrival = Required.value(work.end().minus(Duration.ofMinutes(travel(plan, home) + closing.minutes())));
            for (int position = stops.size() - 1; position >= 0; position--) {
                Stop stop = Required.value(stops.get(position));
                PlanVisit visit = stop.visit();
                Instant bound;
                if (visit == null) bound = Required.value(known).latestStart();
                else {
                    Instant deadline = reserve.deadline(visit.getWindowStart(), visit.getWindowEnd());
                    Instant reached = Required.value(earliest.get(position));
                    bound = reached.isBefore(deadline) ? Required.value(deadline.minusNanos(1)) : reached;
                }
                if (bound.isBefore(latestArrival)) latestArrival = bound;
                if (position > 0) latestArrival = Required.value(latestArrival.minus(Duration.ofMinutes(Required.value(stops.get(position - 1)).minutes() + stop.travel())));
            }
            Instant latestDeparture = Required.value(latestArrival.minus(Duration.ofMinutes(initial.travel())));
            long usual = Math.max(0, Math.min(waiting, Duration.between(departure, latestDeparture).toMinutes()));
            List<Placement> placements = new ArrayList<>();
            placements: for (long delay = usual; delay <= (spending ? waiting : usual); delay++) {
            Instant actualDeparture = Required.value(departure.plus(Duration.ofMinutes(delay)));
            Map<String, Instant> arrivals = new LinkedHashMap<>();
            @Nullable Instant lunchStart = null;
            for (int position = 0; position < stops.size(); position++) {
                Instant shifted = Required.value(Required.value(earliest.get(position)).plus(Duration.ofMinutes(Math.max(0, delay - Required.value(waits.get(position))))));
                PlanVisit visit = Required.value(stops.get(position)).visit();
                if (visit != null ? !shifted.isBefore(visit.getWindowEnd()) : shifted.isAfter(Required.value(known).latestStart())) break placements;
                if (visit != null) arrivals.put(visit.getId(), shifted);
                else lunchStart = shifted;
            }
            long unpaid = 0;
            if (known != null) {
                if (at == LunchAt.START) lunchStart = known.earliestStart();
                else if (at == LunchAt.END) lunchStart = latest(returned, known.earliestStart());
                else unpaid = known.durationMinutes();
            }
            List<WorkingSegment> segments = new ArrayList<>(); segments.add(new WorkingSegment(actualDeparture, returned, Required.value(List.copyOf(ids))));
            long buffer = bufferSeconds(reserve, Required.value(route.getVisits().subList(first, end)), arrivals);
            placements.add(new Placement(Duration.between(actualDeparture, returned).toMinutes() - unpaid,
                    Math.max(0, Duration.between(latest(actualDeparture, route.getShiftEnd()), returned).toMinutes()),
                    driving + travel(plan, home), waiting - delay, meters + home.meters(), buffer, arrivals, segments, lunchStart));
            }
            return placements;
        }

        boolean allowed(Placement value) {
            if (value.paid() <= route.getMaxDailyMinutes() && value.overtime() <= route.getMaxOvertimeMinutes()) return true;
            if (value.paid() > route.getMaxDailyMinutes() && value.waiting() > 0) refused = true;
            return false;
        }
        java.math.BigDecimal cost(Placement value) {
            return Monetary.numerator(value.paid(), value.overtime(), value.meters(), plan.getRegularHourly(), plan.getOvertimeHourly(), plan.getMileagePerMile());
        }
        /** Dominance between placements that have both passed {@code interval} working intervals. */
        boolean dominates(Placement first, Placement second, int interval) {
            return first.paid() <= second.paid() && first.overtime() <= second.overtime() && first.waiting() <= second.waiting() && first.buffer() <= second.buffer()
                    && cost(first).compareTo(cost(second)) <= 0 && first.segments().size() == second.segments().size() && departureOrder(first, second) <= 0
                    && lunchOrder(first, second, interval) <= 0;
        }
        /** The score's order, then the tie breaks: earlier departures, then the earlier lunch. */
        int compare(Placement first, Placement second, int interval) {
            int order = Long.compare(first.overtime(), second.overtime());
            if (order == 0) order = Long.compare(first.buffer(), second.buffer());
            if (order == 0) order = cost(first).compareTo(cost(second));
            if (order == 0) order = Long.compare(first.waiting(), second.waiting());
            if (order == 0) order = Long.compare(first.paid(), second.paid());
            if (order == 0) order = departureOrder(first, second);
            return order == 0 ? lunchOrder(first, second, interval) : order;
        }
        int lunchOrder(Placement first, Placement second, int interval) {
            Instant left = effectiveLunch(first, interval), right = effectiveLunch(second, interval);
            if (left == null || right == null) return 0;
            return left.compareTo(right);
        }
        int departureOrder(Placement first, Placement second) {
            for (int index = 0; index < Math.min(first.segments().size(), second.segments().size()); index++) {
                int order = first.segments().get(index).departure().compareTo(second.segments().get(index).departure());
                if (order != 0) return order;
            }
            return Integer.compare(first.segments().size(), second.segments().size());
        }
    }

    private static RouteResult infeasibleRoute(DayPlan plan, TechRoute route, Map<String, Instant> arrivals, List<WorkingSegment> segments) {
        List<Work> work = workingIntervals(route);
        long paid = 0, overtime = 0, drive = 0, waiting = 0, meters = 0;
        long segmentDrive = 0, segmentWaiting = 0, segmentMeters = 0;
        List<Timing> segmentTimings = new ArrayList<>();
        int interval = 0;
        Segment segment = null;
        boolean feasible = true;
        for (PlanVisit visit : route.getVisits()) {
            if (!route.getQualifiedServiceIds().contains(visit.getServiceId())) feasible = false;
            boolean placed = false;
            while (interval < work.size()) {
                Work shift = work.get(interval);
                String from = segment == null ? route.getId() : segment.previous();
                DayPlan.RoadLeg road = plan.getMatrix().get(from + ">" + visit.getId());
                DayPlan.RoadLeg returnHome = plan.getMatrix().get(visit.getId() + ">" + route.getId() + ":return");
                if (road == null || returnHome == null) { feasible = false; break; }
                long travel = travel(plan, road);
                Instant depart = segment == null ? latest(shift.start(), Required.value(visit.getWindowStart().minus(Duration.ofMinutes(travel)))) : segment.departure();
                Instant fromTime = segment == null ? depart : segment.done();
                Instant arrival = latest(Required.value(fromTime.plus(Duration.ofMinutes(travel))), visit.getWindowStart());
                Instant doneAtHome = arrival.plus(Duration.ofMinutes(visit.getDurationMinutes() + travel(plan, returnHome)));
                if (arrival.isBefore(visit.getWindowEnd()) && !doneAtHome.isAfter(shift.end())) {

                    segmentWaiting += Math.max(0, Duration.between(fromTime.plus(Duration.ofMinutes(travel)), arrival).toMinutes());
                    segmentTimings.add(new Timing(visit, arrival, segmentWaiting));
                    segmentDrive += travel; segmentMeters += road.meters();
                    segment = new Segment(visit.getId(), depart, Required.value(arrival.plus(Duration.ofMinutes(visit.getDurationMinutes())))); arrivals.put(visit.getId(), arrival);
                    placed = true;
                    break;
                }
                if (segment != null) {
                    DayPlan.RoadLeg home = plan.getMatrix().get(segment.previous() + ">" + route.getId() + ":return");
                    if (home == null) { feasible = false; break; }
                    Instant back = segment.done().plus(Duration.ofMinutes(travel(plan, home)));
                    if (back.isAfter(shift.end())) feasible = false;
                    long delay = delayDeparture(plan.getArrivalBuffer(), segmentTimings, segmentWaiting, arrivals);
                    Instant departure = Required.value(segment.departure().plus(Duration.ofMinutes(delay)));
                    segments.add(new WorkingSegment(departure, Required.value(back),
                            Required.value(segmentTimings.stream().<String>map((Timing timing) -> timing.visit().getId()).toList())));
                    paid = Math.addExact(paid, Duration.between(departure, back).toMinutes());
                    overtime = Math.addExact(overtime, Math.max(0, Duration.between(latest(departure, route.getShiftEnd()), back).toMinutes()));
                    drive += segmentDrive + travel(plan, home); waiting += segmentWaiting - delay; meters = Math.addExact(meters, segmentMeters + home.meters());
                    segmentTimings.clear();
                    segment = null;
                    segmentDrive = segmentWaiting = segmentMeters = 0;
                }
                interval++;
            }
            if (!placed) feasible = false;
        }
        if (segment != null) {
            DayPlan.RoadLeg home = plan.getMatrix().get(segment.previous() + ">" + route.getId() + ":return");
            if (home == null || interval >= work.size()) feasible = false;
            else {
                Instant back = segment.done().plus(Duration.ofMinutes(travel(plan, home)));
                if (back.isAfter(work.get(interval).end())) feasible = false;
                long delay = delayDeparture(plan.getArrivalBuffer(), segmentTimings, segmentWaiting, arrivals);
                Instant departure = Required.value(segment.departure().plus(Duration.ofMinutes(delay)));
                segments.add(new WorkingSegment(departure, Required.value(back),
                        Required.value(segmentTimings.stream().<String>map((Timing timing) -> timing.visit().getId()).toList())));
                paid = Math.addExact(paid, Duration.between(departure, back).toMinutes());
                overtime = Math.addExact(overtime, Math.max(0, Duration.between(latest(departure, route.getShiftEnd()), back).toMinutes()));
                drive += segmentDrive + travel(plan, home); waiting += segmentWaiting - delay; meters = Math.addExact(meters, segmentMeters + home.meters());
            }
        }
        if (paid > route.getMaxDailyMinutes() || overtime > route.getMaxOvertimeMinutes()) feasible = false;
        return new RouteResult(feasible, paid, overtime, drive, waiting, meters, bufferSeconds(plan.getArrivalBuffer(), route.getVisits(), arrivals));
    }

    // Absorb waiting without moving the segment's return time. The earliest equivalent
    // departure is the first point at which all removable waiting has disappeared. No arrival
    // moves past its buffer deadline, and one already at or past it does not move at all.
    private static long delayDeparture(PlanFacts.ArrivalBuffer reserve, List<Timing> timings, long waiting, Map<String, Instant> arrivals) {
        long delay = waiting;
        for (Timing timing : timings) {
            Instant deadline = reserve.deadline(timing.visit().getWindowStart(), timing.visit().getWindowEnd());
            long slack = timing.arrival().isBefore(deadline) ? Duration.between(timing.arrival(), deadline.minusNanos(1)).toMinutes() : 0;
            delay = Math.min(delay, slack + timing.waitingBefore());
        }
        delay = Math.max(0, delay);
        for (Timing timing : timings) arrivals.put(timing.visit().getId(), Required.value(timing.arrival()
                .plus(Duration.ofMinutes(Math.max(0, delay - timing.waitingBefore())))));
        return delay;
    }

    static List<Work> workingIntervals(TechRoute route) {
        List<Work> work = new ArrayList<>();
        Instant end = route.getShiftEnd().plus(Duration.ofMinutes(route.getMaxOvertimeMinutes()));
        Instant cursor = route.getShiftStart();
        List<TechRoute.Unavailable> absences = new ArrayList<>(route.getUnavailable());
        absences.sort(Comparator.comparing((TechRoute.Unavailable absence) -> absence.start()));
        for (TechRoute.Unavailable absence : absences) {
            Instant beforeEnd = absence.start().isBefore(end) ? absence.start() : end;
            if (cursor.isBefore(beforeEnd)) work.add(new Work(cursor, Required.value(beforeEnd)));
            if (cursor.isBefore(absence.end())) cursor = absence.end();
            if (!cursor.isBefore(end)) break;
        }
        if (cursor.isBefore(end)) work.add(new Work(cursor, Required.value(end)));
        return work;
    }

    static long travel(DayPlan plan, DayPlan.RoadLeg road) {
        return dev.waterflex.scheduler.Monetary.bufferedMinutes(road.seconds(), plan.getTravelBufferPct(), plan.getTravelBufferMinutes());
    }
    private static Instant latest(Instant a, Instant b) { return a.isAfter(b) ? a : b; }
}
