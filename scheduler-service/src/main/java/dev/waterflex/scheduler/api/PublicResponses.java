package dev.waterflex.scheduler.api;

import dev.waterflex.scheduler.api.PublicTypes.TechnicianDayVersion;
import dev.waterflex.scheduler.api.PublicTypes.Window;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.optimizer.DayPlan;
import dev.waterflex.scheduler.optimizer.PlanFacts;
import dev.waterflex.scheduler.optimizer.PlanVisit;
import dev.waterflex.scheduler.optimizer.RouteEvaluator;
import dev.waterflex.scheduler.optimizer.SchedulingPolicy;
import dev.waterflex.scheduler.optimizer.TechRoute;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/** Public response bodies. Constructors enforce the guarantees the contract promises to WaterFlex Software. */
public final class PublicResponses {
    private static final Pattern SHA256 = dev.waterflex.scheduler.Required.value(Pattern.compile("[0-9a-f]{64}"));
    private PublicResponses() { }

    public record WhoAmI(String tenantId) {
        public WhoAmI { Input.present(tenantId, "tenantId"); }
    }

    /**
     * {@code arrivalBufferStart} (spec 1.9.0) is where the appointment's late-arrival buffer begins: an arrival at or
     * after it is still on time but cuts it close. Null when the snapshot carried no {@code rates.arrivalBuffer}.
     */
    public record PlannedStop(String appointmentId, Integer sequence, Instant plannedStart, Instant plannedEnd, @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Instant arrivalBufferStart) {
        public PlannedStop {
            Input.id(appointmentId, "appointmentId");
            Input.integer(sequence, "sequence", 0, Integer.MAX_VALUE);
            Input.present(plannedStart, "plannedStart");
            Input.present(plannedEnd, "plannedEnd");
            if (!plannedStart.isBefore(plannedEnd)) throw new IllegalArgumentException("plannedStart must be before plannedEnd");
        }
        /** True when the planned arrival is inside the late-arrival buffer. */
        boolean insideBuffer() { Instant start = arrivalBufferStart; return start != null && !plannedStart.isBefore(start); }
    }

    /**
     * {@code lunch} (spec 1.13.0) is when the technician takes the day's unpaid lunch break, present exactly when the
     * technician-day carried one. {@code paidMinutes} of {@code regularMinutes} (spec 1.17.0) says how busy the technician
     * is; both are null only in a proposal stored before 1.17.0.
     */
    public record PlannedRoute(String technicianId, LocalDate serviceDate, List<PlannedStop> stops,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable PlannedLunch lunch,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Long paidMinutes,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Long regularMinutes) {
        public PlannedRoute {
            Input.id(technicianId, "technicianId");
            Input.present(serviceDate, "serviceDate");
            stops = Input.list(stops, "stops");
            if ((paidMinutes == null) != (regularMinutes == null)) throw new IllegalArgumentException("paidMinutes and regularMinutes come together");
            if (paidMinutes != null && regularMinutes != null && (paidMinutes < 0 || paidMinutes > regularMinutes))
                throw new IllegalArgumentException("paidMinutes must be between 0 and regularMinutes");
        }
        /** A route from before spec 1.17.0 whose technician-day has no lunch break. */
        public PlannedRoute(String technicianId, LocalDate serviceDate, List<PlannedStop> stops) { this(technicianId, serviceDate, stops, null, null, null); }
    }

    /** The lunch break the scheduler chose, inside the technician-day's lunch window. */
    public record PlannedLunch(Instant start, Instant end) {
        public PlannedLunch {
            Input.present(start, "lunch.start");
            Input.present(end, "lunch.end");
            if (!start.isBefore(end)) throw new IllegalArgumentException("lunch.start must be before lunch.end");
        }
    }

    public enum Decision { IMPROVED, NO_IMPROVEMENT, REJECTED_BY_POLICY }

    /**
     * {@code CURRENT_ROUTE_INFEASIBLE} (spec 1.16.0): the appointments the day already has do not hold, so a booking search
     * offers nothing on it. The search here never gives it, but the Rust scheduler's stored offer sets carry it.
     */
    public enum SkipReason { LOCATION_UNRESOLVED, CURRENT_ROUTE_INFEASIBLE }

    /** A technician-day left exactly as it is; it does not appear in the proposal's routes. */
    public record SkippedTechnicianDay(String technicianId, LocalDate serviceDate, SkipReason reason, String message) {
        public SkippedTechnicianDay {
            Input.id(technicianId, "technicianId");
            Input.present(serviceDate, "serviceDate");
            Input.present(reason, "reason");
            if (Input.present(message, "message").isBlank()) throw new IllegalArgumentException("Blank message");
        }
    }

    /**
     * A proposal never carries overtime: the scheduler never assigns it. {@code stopsInsideBuffer} (spec 1.9.0) counts
     * the stops planned inside their late-arrival buffer; null when the snapshot carried no {@code rates.arrivalBuffer}.
     * {@code costLowerBoundCents} (spec 1.15.0) is a cost no such plan can beat; null when it was not worked out. The
     * calculation here never does, but the Rust scheduler's stored proposals carry it.
     */
    public record DailyProposal(String proposalId, String inputRevision, Decision decision, String reason, List<PlannedRoute> routes,
                                List<String> unresolvedAppointmentIds, List<SkippedTechnicianDay> skippedTechnicianDays,
                                Long costCents, Integer overtimeMinutes, @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Integer stopsInsideBuffer,
                                @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Long costLowerBoundCents) {
        public DailyProposal {
            Input.id(proposalId, "proposalId");
            if (!SHA256.matcher(Input.present(inputRevision, "inputRevision")).matches()) throw new IllegalArgumentException("inputRevision must be a SHA-256 hex digest");
            Input.present(decision, "decision");
            if (Input.present(reason, "reason").isBlank()) throw new IllegalArgumentException("Blank reason");
            routes = Input.list(routes, "routes");
            unresolvedAppointmentIds = Input.uniqueIds(unresolvedAppointmentIds, "unresolvedAppointmentIds");
            skippedTechnicianDays = Input.list(skippedTechnicianDays, "skippedTechnicianDays");
            Set<String> routed = new HashSet<>();
            for (PlannedRoute route : routes) if (!routed.add(route.technicianId())) throw new IllegalArgumentException("Duplicate route for " + route.technicianId());
            for (SkippedTechnicianDay skipped : skippedTechnicianDays)
                if (!routed.add(skipped.technicianId())) throw new IllegalArgumentException("Technician " + skipped.technicianId() + " is both routed and skipped");
            if (Input.present(costCents, "costCents") < 0) throw new IllegalArgumentException("costCents must not be negative");
            Input.integer(overtimeMinutes, "overtimeMinutes", 0, 0);
            if (stopsInsideBuffer != null) Input.integer(stopsInsideBuffer, "stopsInsideBuffer", 0, Integer.MAX_VALUE);
            if (costLowerBoundCents != null && (costLowerBoundCents < 0 || costLowerBoundCents > costCents))
                throw new IllegalArgumentException("costLowerBoundCents must be between 0 and costCents");
        }
    }

    /** A planned stop, with its late-arrival buffer start when the plan has a buffer. */
    static PlannedStop stop(DayPlan plan, PlanVisit visit, int sequence, Instant start) {
        PlanFacts.ArrivalBuffer buffer = plan.getArrivalBuffer();
        return new PlannedStop(visit.getId(), sequence, start, Required.value(start.plus(Duration.ofMinutes(visit.getDurationMinutes()))),
                buffer.none() ? null : buffer.deadline(visit.getWindowStart(), visit.getWindowEnd()));
    }
    /**
     * The route's planned lunch from a feasible evaluation, or null when its technician-day has no lunch. A day with a
     * lunch always has one in a feasible evaluation, so a missing one is an error, never left out.
     */
    static @Nullable PlannedLunch lunch(TechRoute route, RouteEvaluator.Result evaluation) {
        TechRoute.Lunch rule = route.getLunch();
        if (rule == null) return null;
        Instant start = Required.value(evaluation.lunches().get(route.getId()), "lunch for " + route.getId());
        return new PlannedLunch(start, Required.value(start.plus(Duration.ofMinutes(rule.durationMinutes()))));
    }
    /** A route as an answer tells it, from an evaluation in which it holds. */
    static PlannedRoute route(DayPlan plan, TechRoute route, LocalDate serviceDate, RouteEvaluator.Result evaluation) {
        List<PlannedStop> stops = new ArrayList<>();
        for (int index = 0; index < route.getVisits().size(); index++) {
            PlanVisit visit = Required.value(route.getVisits().get(index));
            stops.add(stop(plan, visit, index, Required.value(evaluation.arrivals().get(visit.getId()), "arrival for " + visit.getId())));
        }
        return new PlannedRoute(route.getId(), serviceDate, Required.value(List.copyOf(stops)), lunch(route, evaluation),
                evaluation.paidMinutes(route), SchedulingPolicy.regularCapacity(route));
    }
    /** The stops planned inside their late-arrival buffer, or null when the plan has no buffer. */
    static @Nullable Integer stopsInsideBuffer(DayPlan plan, List<PlannedRoute> routes) {
        if (plan.getArrivalBuffer().none()) return null;
        int inside = 0;
        for (PlannedRoute route : routes) for (PlannedStop stop : route.stops()) if (stop.insideBuffer()) inside++;
        return inside;
    }

    /**
     * Why a technician-day kept at its planned starts does not hold (spec 1.13.0): no place the lunch order allows holds
     * the lunch, a planned start cannot be kept, or the technician is not qualified for one of its appointments.
     */
    public enum UnheldReason { NO_ROOM_FOR_LUNCH, PLANNED_STARTS_NOT_KEPT, NOT_QUALIFIED }

    /** A technician-day that does not hold at its planned starts (spec 1.13.0); it does not appear in the routes. */
    public record UnheldTechnicianDay(String technicianId, LocalDate serviceDate, UnheldReason reason) {
        public UnheldTechnicianDay {
            Input.id(technicianId, "technicianId");
            Input.present(serviceDate, "serviceDate");
            Input.present(reason, "reason");
        }
    }

    /**
     * POST /api/v1/routes/evaluate: the snapshot's routes timed exactly in their given order, and whether the metro
     * day holds every window, shift and paid limit. Timed again, a day that does not hold has no routes, since it cannot
     * be timed as given. Kept at its planned starts, {@code unheldTechnicianDays} is present (spec 1.13.0): every
     * technician-day that holds is routed and each that does not is listed there with its reason, so feasible is false
     * exactly when the list is not empty, or when the day's appointments are repeated or unassigned (then no routes and
     * no list entries). Technician-days that could not be located are skipped, not timed.
     */
    public record RouteEvaluation(Boolean feasible, List<PlannedRoute> routes, List<SkippedTechnicianDay> skippedTechnicianDays,
                                  Long costCents, Integer overtimeMinutes, @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Integer stopsInsideBuffer,
                                  @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable List<UnheldTechnicianDay> unheldTechnicianDays) {
        /** An evaluation timed again, which lists no unheld technician-days. */
        public RouteEvaluation(Boolean feasible, List<PlannedRoute> routes, List<SkippedTechnicianDay> skippedTechnicianDays, Long costCents,
                               Integer overtimeMinutes, @Nullable Integer stopsInsideBuffer) {
            this(feasible, routes, skippedTechnicianDays, costCents, overtimeMinutes, stopsInsideBuffer, null);
        }
        public RouteEvaluation {
            Input.present(feasible, "feasible");
            routes = Input.list(routes, "routes");
            List<UnheldTechnicianDay> unheld = unheldTechnicianDays == null ? null : Input.list(unheldTechnicianDays, "unheldTechnicianDays");
            unheldTechnicianDays = unheld;
            if (unheld == null && !feasible && !routes.isEmpty()) throw new IllegalArgumentException("A day that does not hold has no timed routes");
            if (unheld != null && feasible && !unheld.isEmpty()) throw new IllegalArgumentException("A day with unheld technician-days does not hold");
            skippedTechnicianDays = Input.list(skippedTechnicianDays, "skippedTechnicianDays");
            Set<String> routed = new HashSet<>();
            for (PlannedRoute route : routes) if (!routed.add(route.technicianId())) throw new IllegalArgumentException("Duplicate route for " + route.technicianId());
            for (SkippedTechnicianDay skipped : skippedTechnicianDays)
                if (!routed.add(skipped.technicianId())) throw new IllegalArgumentException("Technician " + skipped.technicianId() + " is both routed and skipped");
            if (unheld != null) for (UnheldTechnicianDay day : unheld)
                if (!routed.add(day.technicianId())) throw new IllegalArgumentException("Technician " + day.technicianId() + " is listed as unheld and also routed or skipped");
            if (Input.present(costCents, "costCents") < 0) throw new IllegalArgumentException("costCents must not be negative");
            Input.integer(overtimeMinutes, "overtimeMinutes", 0, 1440);
            if (stopsInsideBuffer != null) Input.integer(stopsInsideBuffer, "stopsInsideBuffer", 0, Integer.MAX_VALUE);
        }
    }

    /** What one timed route uses (spec 1.12.0): buffered drive and paid minutes, road meters, modeled cost and late-arrival buffer seconds. */
    public record RouteTotals(Long driveMinutes, Long meters, Long paidMinutes, Long costCents, Long bufferSeconds) {
        public RouteTotals {
            if (Input.present(driveMinutes, "driveMinutes") < 0 || Input.present(meters, "meters") < 0 || Input.present(paidMinutes, "paidMinutes") < 0
                    || Input.present(costCents, "costCents") < 0 || Input.present(bufferSeconds, "bufferSeconds") < 0)
                throw new IllegalArgumentException("Route totals must not be negative");
        }
    }

    /** One road leg of an insertion: its road seconds and meters, and its minutes with the client's travel buffer. */
    public record InsertionLeg(Long seconds, Long meters, Integer bufferedMinutes) {
        public InsertionLeg {
            if (Input.present(seconds, "seconds") < 0 || Input.present(meters, "meters") < 0) throw new IllegalArgumentException("seconds and meters must not be negative");
            Input.integer(bufferedMinutes, "bufferedMinutes", 0, Integer.MAX_VALUE);
        }
    }

    /**
     * A planned start the route holds with the job in this gap, and the arrival window it would promise.
     * {@code keepsWindow} is present only when the job carried a promised window: true when this start keeps it.
     * {@code stops} is present only when the request asked for routes.
     */
    public record InsertionStart(Instant plannedStart, Window window,
                                 @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Boolean keepsWindow,
                                 RouteTotals timed,
                                 @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable List<PlannedStop> stops) {
        public InsertionStart {
            Input.present(plannedStart, "plannedStart");
            Input.present(window, "window");
            if (plannedStart.isBefore(window.start()) || !plannedStart.isBefore(window.end())) throw new IllegalArgumentException("plannedStart must be inside window");
            Input.present(timed, "timed");
            if (stops != null) stops = Input.list(stops, "stops");
        }
    }

    /**
     * One place the job could go: after {@code afterAppointmentId} (null at the start of the day) and before
     * {@code beforeAppointmentId} (null at its end). The legs and the added values are present exactly when the gap is
     * routable; a leg with no road route is never reported as zero. {@code replaced} is the leg the job would break,
     * absent on a day with no appointments, where nothing is replaced.
     */
    public record InsertionGap(@com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable String afterAppointmentId,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable String beforeAppointmentId,
                               Boolean routable,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable InsertionLeg toJob,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable InsertionLeg fromJob,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable InsertionLeg replaced,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Long addedSeconds,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Long addedMeters,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Integer addedBufferedMinutes,
                               List<InsertionStart> starts) {
        public InsertionGap {
            if (afterAppointmentId != null) Input.id(afterAppointmentId, "afterAppointmentId");
            if (beforeAppointmentId != null) Input.id(beforeAppointmentId, "beforeAppointmentId");
            boolean routed = Input.present(routable, "routable");
            if (routed != (toJob != null) || routed != (fromJob != null) || routed != (addedSeconds != null) || routed != (addedMeters != null)
                    || routed != (addedBufferedMinutes != null))
                throw new IllegalArgumentException("A gap has its legs and added values exactly when it is routable");
            if (replaced != null && !routed) throw new IllegalArgumentException("A gap that is not routable has no replaced leg");
            starts = Input.list(starts, "starts");
            if (!routed && !starts.isEmpty()) throw new IllegalArgumentException("A gap that is not routable has no starts");
        }
    }

    /**
     * One technician-day of an insertion answer. {@code holdsAsGiven} says whether the day holds before the job is
     * added and {@code qualified} whether the technician can do the job's service; a day that fails either has no
     * starts in any gap. {@code asGiven} is present exactly when the day holds as given, and {@code stops} only when it
     * does and the request asked for routes.
     */
    public record InsertionTechnicianDay(String technicianId, LocalDate serviceDate, Boolean holdsAsGiven, Boolean qualified,
                                         @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable RouteTotals asGiven,
                                         @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable List<PlannedStop> stops,
                                         List<InsertionGap> gaps) {
        public InsertionTechnicianDay {
            Input.id(technicianId, "technicianId");
            Input.present(serviceDate, "serviceDate");
            if (Input.present(holdsAsGiven, "holdsAsGiven") != (asGiven != null)) throw new IllegalArgumentException("A day has its totals exactly when it holds as given");
            Input.present(qualified, "qualified");
            if (stops != null) {
                if (!holdsAsGiven) throw new IllegalArgumentException("A day that does not hold has no timed stops");
                stops = Input.list(stops, "stops");
            }
            gaps = Input.list(gaps, "gaps");
            if (gaps.isEmpty()) throw new IllegalArgumentException("A technician-day has at least one gap");
            if (!holdsAsGiven || !qualified) for (InsertionGap gap : gaps)
                if (!gap.starts().isEmpty()) throw new IllegalArgumentException("A day that does not hold, or an unqualified technician, has no starts");
        }
    }

    /** POST /api/v1/routes/insertions: every technician-day that could be located, with the gaps the job could go in. */
    public record RouteInsertionResult(String routingIdentity, List<InsertionTechnicianDay> technicianDays, List<SkippedTechnicianDay> skippedTechnicianDays) {
        public RouteInsertionResult {
            if (Input.present(routingIdentity, "routingIdentity").isBlank()) throw new IllegalArgumentException("Blank routingIdentity");
            technicianDays = Input.list(technicianDays, "technicianDays");
            skippedTechnicianDays = Input.list(skippedTechnicianDays, "skippedTechnicianDays");
            Set<PublicTypes.Key> answered = new HashSet<>();
            for (InsertionTechnicianDay day : technicianDays)
                if (!answered.add(new PublicTypes.Key(day.technicianId(), day.serviceDate()))) throw new IllegalArgumentException("Duplicate technician-day " + day.technicianId());
            for (SkippedTechnicianDay skipped : skippedTechnicianDays)
                if (!answered.add(new PublicTypes.Key(skipped.technicianId(), skipped.serviceDate())))
                    throw new IllegalArgumentException("Technician-day " + skipped.technicianId() + " is both answered and skipped");
        }
    }

    /** A located appointment on a drawn route. */
    /** A drawn stop and where its coordinates came from. */
    public record LocatedStop(String appointmentId, Integer sequence, Double lat, Double lng, PublicTypes.CoordinateSource source) {
        public LocatedStop {
            Input.id(appointmentId, "appointmentId");
            Input.integer(sequence, "sequence", 0, Integer.MAX_VALUE);
            coordinate(lat, 90, "lat");
            coordinate(lng, 180, "lng");
            Input.present(source, "source");
        }
    }

    /** One road leg of a route segment, as [lng, lat] positions. */
    public record GeometryLeg(Integer segment, Integer legIndex, Long seconds, Long meters, List<List<Double>> coordinates) {
        public GeometryLeg {
            Input.integer(segment, "segment", 0, Integer.MAX_VALUE);
            Input.integer(legIndex, "legIndex", 0, Integer.MAX_VALUE);
            if (Input.present(seconds, "seconds") < 0 || Input.present(meters, "meters") < 0) throw new IllegalArgumentException("seconds and meters must not be negative");
            coordinates = Input.list(coordinates, "coordinates");
            if (coordinates.size() < 2) throw new IllegalArgumentException("A leg has at least two positions");
            for (List<Double> position : coordinates) {
                if (position.size() != 2) throw new IllegalArgumentException("A position is [lng, lat]");
                coordinate(position.get(0), 180, "lng");
                coordinate(position.get(1), 90, "lat");
            }
        }
    }

    /**
     * A technician-day drawn on roads: its located stops in order, and the legs of each segment from start to end.
     * Approved absences split the day into segments, numbered in time order.
     */
    public record GeometryRoute(String technicianId, LocalDate serviceDate, List<LocatedStop> stops, List<GeometryLeg> legs) {
        public GeometryRoute {
            Input.id(technicianId, "technicianId");
            Input.present(serviceDate, "serviceDate");
            stops = Input.list(stops, "stops");
            legs = Input.list(legs, "legs");
            if (stops.isEmpty() != legs.isEmpty()) throw new IllegalArgumentException("A route is drawn exactly when it has stops");
        }
    }

    public record RouteGeometry(String routingIdentity, List<GeometryRoute> routes, List<SkippedTechnicianDay> skippedTechnicianDays) {
        public RouteGeometry {
            if (Input.present(routingIdentity, "routingIdentity").isBlank()) throw new IllegalArgumentException("Blank routingIdentity");
            routes = Input.list(routes, "routes");
            skippedTechnicianDays = Input.list(skippedTechnicianDays, "skippedTechnicianDays");
            Set<String> drawn = new HashSet<>();
            for (GeometryRoute route : routes) if (!drawn.add(route.technicianId())) throw new IllegalArgumentException("Duplicate route for " + route.technicianId());
            for (SkippedTechnicianDay skipped : skippedTechnicianDays)
                if (!drawn.add(skipped.technicianId())) throw new IllegalArgumentException("Technician " + skipped.technicianId() + " is both drawn and skipped");
        }
    }

    private static void coordinate(@Nullable Double value, double limit, String field) {
        if (value == null || !Double.isFinite(value) || Math.abs(value) > limit) throw new IllegalArgumentException("Invalid " + field);
    }

    public record Offer(String offerId, LocalDate serviceDate, Window window) {
        public Offer {
            Input.id(offerId, "offerId");
            Input.present(serviceDate, "serviceDate");
            Input.present(window, "window");
        }
    }

    /**
     * How a booking search's refinement pass ended: it finished; its cap, the deadline or the job's few windows cut it
     * short; it did not run (the insertion pass used the whole deadline, or the configured variant has none); or routing
     * or a remote engine failed it.
     */
    public enum Refinement { COMPLETE, SHORTENED, SKIPPED, UNAVAILABLE, SHED }

    /** What ended a SHORTENED refinement: its own cap (an optional refinement only) or the search's deadline. */
    public enum RefinementStop { CAP, DEADLINE }

    /**
     * Technician-days that could not be located are left out of the search and listed in {@code skippedTechnicianDays}.
     * {@code refinement} is null only for an offer set answered before spec 1.2.0, and {@code incompleteDates} only for one
     * answered before 1.3.0, when replayed from storage; each is then left out of the JSON, never invented.
     * {@code refinementStop} (spec 1.5.0) says what ended a SHORTENED refinement and is null for any other outcome, or
     * for an offer set answered before 1.5.0. {@code regularWindowsFound} (spec 1.5.0) is how many distinct regular
     * windows the first pass found, the number compared with the client's threshold; null when the first pass did not
     * finish, so the count is not known, or before 1.5.0. {@code stageTimings} (spec 1.14.0) is how long the search's
     * stages took; null only for an offer set answered before 1.14.0.
     */
    public record OfferSet(String offerSetId, Instant expiresAt, List<Offer> offers, Boolean searchComplete, List<SkippedTechnicianDay> skippedTechnicianDays,
                           @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Refinement refinement,
                           @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable List<LocalDate> incompleteDates,
                           @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable RefinementStop refinementStop,
                           @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Integer regularWindowsFound,
                           @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable StageTimings stageTimings) {
        public OfferSet {
            Input.id(offerSetId, "offerSetId");
            Input.present(expiresAt, "expiresAt");
            offers = Input.list(offers, "offers");
            if (offers.size() > 4) throw new IllegalArgumentException("At most four offers");
            Set<String> ids = new HashSet<>();
            for (Offer offer : offers) if (!ids.add(offer.offerId())) throw new IllegalArgumentException("Duplicate offer " + offer.offerId());
            Input.present(searchComplete, "searchComplete");
            skippedTechnicianDays = Input.list(skippedTechnicianDays, "skippedTechnicianDays");
            if (incompleteDates != null) {
                incompleteDates = Input.list(incompleteDates, "incompleteDates");
                if (!new java.util.ArrayList<>(new java.util.TreeSet<>(incompleteDates)).equals(incompleteDates))
                    throw new IllegalArgumentException("incompleteDates must be ascending without repeats");
                if (!incompleteDates.isEmpty() && searchComplete) throw new IllegalArgumentException("A complete search has no incomplete dates");
            }
            if (refinementStop != null && refinement != Refinement.SHORTENED) throw new IllegalArgumentException("Only a SHORTENED refinement has a refinementStop");
            if (regularWindowsFound != null) Input.integer(regularWindowsFound, "regularWindowsFound", 0, Integer.MAX_VALUE);
        }
    }

    /**
     * How long a booking search's stages took, in whole milliseconds of wall time. {@code insertionMs}: the greedy
     * insertion pass. {@code refinementMs}: the refinement step, routing its wider neighborhoods included, from its
     * start to its end however it ended; null when no refinement started (SKIPPED or SHED, or the insertion pass ran
     * out the deadline), never 0 in its place.
     */
    public record StageTimings(Long insertionMs,
                               @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Long refinementMs) {
        public StageTimings {
            Input.present(insertionMs, "insertionMs");
            if (insertionMs < 0) throw new IllegalArgumentException("insertionMs must not be negative");
            if (refinementMs != null && refinementMs < 0) throw new IllegalArgumentException("refinementMs must not be negative");
        }
    }

    public record Hold(String holdId, String offerId, Instant expiresAt) {
        public Hold {
            Input.id(holdId, "holdId");
            Input.id(offerId, "offerId");
            Input.present(expiresAt, "expiresAt");
        }
    }

    public record Released(Boolean released) {
        public Released {
            if (!Boolean.TRUE.equals(released)) throw new IllegalArgumentException("released must be true");
        }
    }

    public record Assignment(String appointmentId, String technicianId, LocalDate serviceDate, Integer sequence,
                             Instant plannedStart, Instant plannedEnd) {
        public Assignment {
            Input.id(appointmentId, "appointmentId");
            Input.id(technicianId, "technicianId");
            Input.present(serviceDate, "serviceDate");
            Input.integer(sequence, "sequence", 0, Integer.MAX_VALUE);
            Input.present(plannedStart, "plannedStart");
            Input.present(plannedEnd, "plannedEnd");
            if (!plannedStart.isBefore(plannedEnd)) throw new IllegalArgumentException("plannedStart must be before plannedEnd");
        }
    }

    public record CommitReceipt(String receiptId, List<Assignment> assignments, List<TechnicianDayVersion> technicianDays) {
        public CommitReceipt {
            Input.id(receiptId, "receiptId");
            assignments = Input.list(assignments, "assignments");
            technicianDays = Input.list(technicianDays, "technicianDays");
        }
    }

    /**
     * The codes a host switches on. Each carries its retry rule (spec 1.11.0): retryable when sending the same call again,
     * with the same requestId and nothing changed, can succeed after Retry-After. A host that retries automatically
     * retries exactly these; every other code needs a change, a person or a new requestId first.
     */
    public enum ErrorCode {
        INVALID_REQUEST(false), NOT_FOUND(false), STALE(false), NOT_COMMITTABLE(false), HOLD_UNAVAILABLE(false), INCOMPLETE_FACTS(false),
        BUSY(true), ROUTING_UNAVAILABLE(true), CALCULATION_UNAVAILABLE(true), CANCELLED(false), SERVICE_UNAVAILABLE(true),
        CURRENT_ROUTES_INFEASIBLE(false), INTERNAL_ERROR(false);

        private final boolean retryable;
        ErrorCode(boolean retryable) { this.retryable = retryable; }
        public boolean retryable() { return retryable; }
    }

    /**
     * A refusal. {@code retryable} always follows {@code error} (see {@link ErrorCode}) and is never read from the input,
     * so an answer stored before spec 1.11.0, which has none, is replayed with the same rule as a new one.
     */
    public record Problem(ErrorCode error, String message, Boolean retryable) {
        public Problem {
            retryable = Input.present(error, "error").retryable();
            if (Input.present(message, "message").isEmpty()) throw new IllegalArgumentException("Empty message");
        }

        public Problem(ErrorCode error, String message) { this(error, message, Required.value(Boolean.valueOf(error.retryable()))); }
    }

    /** How far a daily or repair proposal request has come (spec 1.4.0). */
    public enum RequestState { QUEUED, RUNNING, COMPLETED }

    /** The operations whose requests report their status. */
    public enum RequestOperation { DAILY_PROPOSAL, REPAIR_PROPOSAL }

    /**
     * The answer a request ended with: the HTTP status and body the call answers (201 with the proposal, or a Problem),
     * and for a refusal worth retrying, the seconds to wait first.
     */
    public record RequestResult(Integer status, Object body,
                                @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Integer retryAfterSeconds) {
        public RequestResult {
            Input.integer(status, "status", 200, 599);
            Input.present(body, "body");
            if (status == 201 ? !(body instanceof DailyProposal) : !(body instanceof Problem))
                throw new IllegalArgumentException("A request result is 201 with its proposal, or an error status with a Problem");
            if (retryAfterSeconds != null) Input.integer(retryAfterSeconds, "retryAfterSeconds", 1, 300);
        }
    }

    /** {@code GET /api/v1/requests/{requestId}}, and the 202 answer to a request sent with {@code Prefer: respond-async}. */
    public record RequestStatus(String requestId, RequestOperation operation, RequestState state,
                                @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Instant queuedAt,
                                @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable Instant startedAt,
                                @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Nullable RequestResult result) {
        public RequestStatus {
            Input.requestId(requestId);
            Input.present(operation, "operation");
            Input.present(state, "state");
            if ((state == RequestState.COMPLETED) != (result != null)) throw new IllegalArgumentException("A request has a result exactly when it is COMPLETED");
            if (state == RequestState.QUEUED && startedAt != null) throw new IllegalArgumentException("A queued request has not started");
        }
    }

    /** A STALE refusal with the technician-days concerned; never retryable, since only current records can succeed. */
    public record StaleProblem(String error, String message, Boolean retryable, List<TechnicianDayVersion> changed) {
        public StaleProblem {
            if (!"STALE".equals(error)) throw new IllegalArgumentException("error must be STALE");
            if (Input.present(message, "message").isEmpty()) throw new IllegalArgumentException("Empty message");
            retryable = Required.value(Boolean.valueOf(ErrorCode.STALE.retryable()));
            changed = Input.list(changed, "changed");
            if (changed.isEmpty()) throw new IllegalArgumentException("changed must not be empty");
        }

        public StaleProblem(String error, String message, List<TechnicianDayVersion> changed) {
            this(error, message, Required.value(Boolean.valueOf(ErrorCode.STALE.retryable())), changed);
        }
    }
}
