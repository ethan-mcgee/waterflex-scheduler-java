package dev.waterflex.scheduler.optimizer;

import dev.waterflex.scheduler.Required;
import java.time.Instant;
import java.util.*;
import org.jspecify.annotations.Nullable;

/**
 * Exact feasible timing, with an explicitly diagnostic relaxed trajectory for repair gradients. Evaluates one route
 * against a fact revision; the score path asks for no arrivals and gets a result whose arrival map is empty.
 * Time runs on long nanoseconds after the route's shift start ({@link #offset}), so a leg allocates nothing; the
 * minute and second readings are {@link java.time.Duration}'s own, and arrivals are instants again on the way out.
 */
final class RouteTimeline {
    static final long NANOS_PER_SECOND = 1_000_000_000L, NANOS_PER_MINUTE = 60 * NANOS_PER_SECOND;
    /** This instant as nanoseconds after the origin; exact while the two are within 292 years of each other, else it throws. */
    static long offset(Instant origin, Instant instant) {
        return Math.addExact(Math.multiplyExact(Math.subtractExact(instant.getEpochSecond(), origin.getEpochSecond()), NANOS_PER_SECOND),
                instant.getNano() - origin.getNano());
    }
    /** This instant as nanoseconds after the epoch, or null beyond the 292 years either side of 1970 that a long reaches. */
    static @Nullable Long epochNanos(Instant instant) {
        try { return Math.addExact(Math.multiplyExact(instant.getEpochSecond(), NANOS_PER_SECOND), instant.getNano()); }
        catch (ArithmeticException beyond) { return null; }
    }
    static Instant instant(Instant origin, long offset) { return Required.value(origin.plusNanos(offset)); }
    static long nanos(long minutes) { return Math.multiplyExact(minutes, NANOS_PER_MINUTE); }
    /** {@code Duration.getSeconds}: whole seconds, floored. */
    static long seconds(long nanos) { return Math.floorDiv(nanos, NANOS_PER_SECOND); }
    /** {@code Duration.toMinutes}: the floored whole seconds divided toward zero, as a span of these nanoseconds reads. */
    static long minutes(long nanos) { return seconds(nanos) / 60; }
    /** {@code lunchSeconds} is how far the relaxed walk's lunch ends past the lunch's latest end, in whole seconds rounded up. */
    record Violations(long qualifications, long unavailableRoads, long latenessSeconds,
                      long availabilitySeconds, long capacityMinutes, long lunchSeconds) {
        long total() { return Math.addExact(Math.addExact(Math.addExact(qualifications, unavailableRoads),
                Math.addExact(Math.addExact(latenessSeconds, availabilitySeconds), capacityMinutes)), lunchSeconds); }
    }
    /** {@code arrivals} is empty when the evaluation was asked for the score alone. */
    /**
     * A route's resources; only the fleet's summed resources are priced, rounded once (RouteScoringFacts.cost).
     * {@code bufferSeconds} is the late-arrival buffer the arrivals use ({@link PlanFacts.ArrivalBuffer}): scored, but
     * no violation, since the window end alone decides whether an arrival is on time.
     */
    /**
     * {@code lunch} is the canonical timing's lunch start, read like the arrivals: null when the evaluation was asked
     * for the score alone, for a day without a lunch, and for a route with no canonical timing.
     */
    record Result(Violations violations, Map<String, Instant> arrivals,
                  long paidMinutes, long overtimeMinutes, long driveMinutes, long waitingMinutes, long meters, long bufferSeconds,
                  @Nullable Instant lunch) {
        long hardPenalty() { return violations.total(); }
    }
    private RouteTimeline() { }
    /** The full evaluation with arrivals. */
    static Result evaluate(PlanFacts facts, TechRoute route) { return evaluate(facts, route, true); }
    static Result evaluate(PlanFacts facts, TechRoute route, boolean withArrivals) {
        RoadMatrix roads = facts.roads();
        Instant origin = route.getShiftStart();
        TechRoute.Clock clock = route.clock();
        List<RouteTimingSearch.Block> blocks = clock.blocks();
        var canonical = RouteTimingSearch.solve(facts, route, origin, clock, withArrivals);
        long qualifications = 0;
        for (PlanVisit visit : route.getVisits()) if (!route.getQualifiedServiceIds().contains(visit.getServiceId())) qualifications++;
        TechRoute.LunchClock lunch = clock.lunch();
        if (canonical != null) {
            @Nullable Instant lunchStart = null;
            if (withArrivals && lunch != null) lunchStart = instant(origin, canonical.lunch().length > 0 ? canonical.lunch()[0] : lunch.earliest());
            return result(new Violations(qualifications, 0, 0, 0, 0, 0), canonical.arrivals(),
                    canonical.paid(), canonical.overtime(), canonical.drive(), canonical.waiting(), canonical.meters(), canonical.buffer(), lunchStart);
        }
        // This trajectory is a direction of improvement, never an independent feasible-placement proof.
        // A categorical road failure has no known travel duration. Do not invent one for timing.
        long unavailableRoads = 0;
        int technician = route.roadNumber(facts), previous = technician;
        for (PlanVisit visit : route.getVisits()) {
            int here = visit.roadNumber(facts);
            if (roads.leg(previous, here) == null) unavailableRoads++;
            previous = here;
        }
        if (!route.getVisits().isEmpty() && roads.home(previous, technician) == null) unavailableRoads++;
        if (unavailableRoads > 0) return result(new Violations(qualifications, unavailableRoads, 0, 0, 0, 0), Required.value(Map.of()), 0, 0, 0, 0, 0, 0, null);
        if (route.getVisits().isEmpty()) return result(new Violations(qualifications, 0, 0, 0, 0, 0), Required.value(Map.of()), 0, 0, 0, 0, 0, 0, null);
        PlanFacts.ArrivalBuffer reserve = facts.arrivalBuffer();
        PlanVisit first = Required.value(route.getVisits().getFirst());
        long initialTravel = Required.value(roads.leg(technician, first.roadNumber(facts))).bufferedMinutes();
        // The shift starts at offset 0.
        long departure = Math.max(0, Math.subtractExact(offset(origin, first.getWindowStart()), nanos(initialTravel)));
        long cursor = departure;
        previous = technician;
        long drive = 0, waiting = 0, meters = 0, lateness = 0, buffer = 0;
        Map<String, Instant> arrivals = withArrivals ? new LinkedHashMap<>() : Required.value(Map.of());
        // The relaxed lunch is taken at the first customer the lunch order allows where it is due: the technician is
        // free at or after the earliest start, or the next job would end past the latest start. Lunch then drive eats
        // after a job, before the drive on; drive then lunch eats on arrival, before the job. Failing that it is taken
        // back at the end point. Either way it is a place the canonical lanes walk too, so a relaxed walk that breaks no
        // rule is a canonical timing, and a route with none always reads a positive penalty.
        boolean lunchPending = lunch != null, lunchInside = false;
        boolean lunchFirst = lunch != null && lunch.order().beforeTheDrive();
        long lunchStart = 0;
        for (PlanVisit visit : route.getVisits()) {
            int here = visit.roadNumber(facts);
            RoadMatrix.Leg road = Required.value(roads.leg(previous, here));
            long travel = road.bufferedMinutes();
            long windowStart = offset(origin, visit.getWindowStart());
            if (lunch != null && lunchPending && lunchFirst && previous != technician) {
                long done = Math.addExact(Math.max(Math.addExact(cursor, nanos(travel)), windowStart), nanos(visit.getDurationMinutes()));
                if (cursor >= lunch.earliest() || done > lunch.latestStart()) {
                    lunchStart = Math.max(cursor, lunch.earliest()); cursor = Math.addExact(lunchStart, lunch.duration());
                    lunchPending = false; lunchInside = true;
                }
            }
            long earliest = Math.addExact(cursor, nanos(travel));
            if (lunch != null && lunchPending && !lunchFirst) {
                long done = Math.addExact(Math.max(earliest, windowStart), nanos(visit.getDurationMinutes()));
                if (earliest >= lunch.earliest() || done > lunch.latestStart()) {
                    lunchStart = Math.max(earliest, lunch.earliest()); earliest = Math.addExact(lunchStart, lunch.duration());
                    lunchPending = false; lunchInside = true;
                }
            }
            long arrival = Math.max(earliest, windowStart), windowEnd = offset(origin, visit.getWindowEnd());
            if (arrival >= windowEnd) lateness = Math.addExact(lateness, Math.addExact(seconds(arrival - windowEnd), 1));
            long deadline = windowEnd - reserve.nanos(windowEnd - windowStart);
            if (arrival >= deadline) buffer = Math.addExact(buffer, Math.addExact(seconds(arrival - deadline), 1));
            waiting = Math.addExact(waiting, minutes(arrival - earliest));
            drive = Math.addExact(drive, travel); meters = Math.addExact(meters, road.meters());
            if (withArrivals) arrivals.put(visit.getId(), instant(origin, arrival));
            cursor = Math.addExact(arrival, nanos(visit.getDurationMinutes())); previous = here;
        }
        RoadMatrix.Leg home = Required.value(roads.home(previous, technician));
        long returnMinutes = home.bufferedMinutes();
        if (lunch != null && lunchPending && lunchFirst && (cursor >= lunch.earliest() || Math.addExact(cursor, nanos(returnMinutes)) > lunch.latestStart())) {
            lunchStart = Math.max(cursor, lunch.earliest()); cursor = Math.addExact(lunchStart, lunch.duration());
            lunchPending = false; lunchInside = true;
        }
        long returned = Math.addExact(cursor, nanos(returnMinutes));
        if (lunch != null && lunchPending) lunchStart = Math.max(returned, lunch.earliest());
        long lunchSeconds = 0;
        if (lunch != null && lunchStart > lunch.latestStart()) lunchSeconds = ceilingSeconds(lunchStart - lunch.latestStart());
        drive = Math.addExact(drive, returnMinutes); meters = Math.addExact(meters, home.meters());
        long paid = minutes(returned - departure) - (lunch != null && lunchInside ? lunch.duration() / NANOS_PER_MINUTE : 0);
        long overtimeStart = Math.max(departure, offset(origin, route.getShiftEnd()));
        long lunchAfterShift = lunch != null && lunchInside ? Math.max(0, Math.addExact(lunchStart, lunch.duration()) - Math.max(lunchStart, overtimeStart)) : 0;
        long overtime = Math.max(0, minutes(returned - overtimeStart - lunchAfterShift));
        long permitted = 0;
        for (RouteTimingSearch.Block block : blocks) {
            long start = Math.max(departure, block.start()), end = Math.min(returned, block.end());
            if (start < end) permitted = Math.addExact(permitted, end - start);
        }
        long unavailable = returned - departure - permitted;
        long unavailableSeconds = unavailable == 0 ? 0 : ceilingSeconds(unavailable);
        long capacity = Math.addExact(Math.max(0, paid - route.getMaxDailyMinutes()), Math.max(0, overtime - route.getMaxOvertimeMinutes()));
        return result(new Violations(qualifications, 0, lateness, unavailableSeconds, capacity, lunchSeconds), arrivals, paid, overtime, drive, waiting, meters, buffer, null);
    }
    /** Whole seconds in a positive span, a part second counted as one. */
    private static long ceilingSeconds(long nanos) { return Math.addExact(seconds(nanos), Math.floorMod(nanos, NANOS_PER_SECOND) == 0 ? 0 : 1); }
    private static Result result(Violations violations, Map<String, Instant> arrivals,
            long paid, long overtime, long drive, long waiting, long meters, long buffer, @Nullable Instant lunch) {
        return new Result(violations, arrivals.isEmpty() ? Required.value(Map.of()) : Required.value(Map.copyOf(arrivals)), paid, overtime, drive, waiting, meters, buffer, lunch);
    }
    /** The working intervals from the shift start (offset 0) to the overtime limit, absences removed, as offsets from {@code origin}. */
    static List<RouteTimingSearch.Block> available(TechRoute route, Instant origin) {
        long end = Math.addExact(offset(origin, route.getShiftEnd()), nanos(route.getMaxOvertimeMinutes()));
        List<RouteTimingSearch.Block> blocks = new ArrayList<>();
        long cursor = 0;
        List<TechRoute.Unavailable> unavailable = route.getUnavailable();
        if (unavailable.size() > 1) {
            unavailable = new ArrayList<>(unavailable);
            unavailable.sort(Comparator.comparing((TechRoute.Unavailable absence) -> absence.start()));
        }
        for (TechRoute.Unavailable absence : unavailable) {
            long start = offset(origin, absence.start()), finish = offset(origin, absence.end());
            if (start > cursor) blocks.add(new RouteTimingSearch.Block(cursor, Math.min(start, end)));
            if (finish > cursor) cursor = finish;
            if (cursor >= end) break;
        }
        if (cursor < end) blocks.add(new RouteTimingSearch.Block(cursor, end));
        blocks.removeIf(block -> block.start() >= block.end()); return Required.value(List.copyOf(blocks));
    }
}
