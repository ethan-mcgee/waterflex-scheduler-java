package dev.waterflex.scheduler.api;

import dev.waterflex.scheduler.MetroRouting;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.RoadClient;
import dev.waterflex.scheduler.SearchAdmission;
import dev.waterflex.scheduler.SearchDeadline;
import dev.waterflex.scheduler.api.PublicRequests.DailyProposalRequest;
import dev.waterflex.scheduler.api.PublicRequests.RouteEvaluationRequest;
import dev.waterflex.scheduler.api.PublicResponses.*;
import dev.waterflex.scheduler.optimizer.DailyOperation;
import dev.waterflex.scheduler.optimizer.PlanVisit;
import dev.waterflex.scheduler.optimizer.RouteEvaluator;
import dev.waterflex.scheduler.optimizer.TechRoute;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

/**
 * POST /api/v1/routes/evaluate. Times one metro day's routes exactly in the order the snapshot gives them, with the
 * snapshot's start and end points, and reports whether the day holds. Nothing is optimized, stored or claimed, so a
 * host can check a change to its own facts (a depot's location or endpoints, a technician's depot) before making it.
 * With {@code keepPlannedStarts} every appointment stays at its planned start and only the lunch is placed
 * ({@link RouteEvaluator#evaluateAtPlannedStarts}), so a host can draw a changed lunch rule without moving an arrival.
 */
@Service
public class RouteEvaluations {
    private static final Logger LOG = Required.value(LoggerFactory.getLogger(RouteEvaluations.class));

    private final MetroRouting routing;
    private final DailyPreparation.AddressLocator locator;
    private final SearchAdmission admission;

    @Autowired
    public RouteEvaluations(MetroRouting routing, AddressLocation locator, SearchAdmission admission) {
        this(routing, (DailyPreparation.AddressLocator) locator, admission);
    }

    public RouteEvaluations(MetroRouting routing, DailyPreparation.AddressLocator locator, SearchAdmission admission) {
        this.routing = routing; this.locator = locator; this.admission = admission;
    }

    public DailyProposals.Reply evaluate(String tenantId, String body) {
        RouteEvaluationRequest request;
        try { request = PublicRequests.read(body, RouteEvaluationRequest.class); }
        catch (IllegalArgumentException invalid) { return DailyProposals.Reply.of(400, new Problem(ErrorCode.INVALID_REQUEST, DailyProposals.invalidRequest(invalid))); }
        try {
            RouteEvaluation evaluation = DailyOperation.execute(admission, Required.value(Duration.ofSeconds(20)), () -> evaluate(request),
                    receipt -> LOG.info("Public route evaluation tenant={} {}", tenantId, receipt));
            return DailyProposals.Reply.of(200, evaluation);
        } catch (MetroRouting.UnknownMetro unknown) {
            return DailyProposals.Reply.of(422, new Problem(ErrorCode.INCOMPLETE_FACTS, Required.value(unknown.getMessage())));
        } catch (RoadClient.RoadUnavailable unavailable) {
            return DailyProposals.Reply.of(503, DailyProposals.routingUnavailable(unavailable));
        } catch (SearchAdmission.Busy busy) {
            return DailyProposals.Reply.of(429, new Problem(ErrorCode.BUSY, "Search capacity exhausted"));
        } catch (SearchDeadline.Expired expired) {
            return DailyProposals.Reply.of(503, new Problem(ErrorCode.CALCULATION_UNAVAILABLE, "The calculation deadline passed"));
        }
    }

    private RouteEvaluation evaluate(RouteEvaluationRequest request) {
        // Preparation takes a proposal request; the identity is local to this call and never stored.
        var prepared = DailyPreparation.prepare(new DailyProposalRequest(Required.value(UUID.randomUUID().toString()), request.serviceDate(), request.snapshot()),
                routing, locator);
        var plan = prepared.plan();
        long started = System.nanoTime();
        RouteEvaluator.Result result;
        try { result = request.keepsPlannedStarts() ? RouteEvaluator.evaluateAtPlannedStarts(plan) : RouteEvaluator.evaluate(plan); }
        finally {
            // The timing itself is the call's calculation time; routing was measured while the day was prepared.
            SearchDeadline deadline = SearchDeadline.current();
            if (deadline != null) deadline.telemetry().calculation(System.nanoTime() - started);
        }
        boolean kept = request.keepsPlannedStarts();
        // Timed again, a day that does not hold cannot be timed as given: the evaluation stops at the first stop it cannot
        // reach. Kept at its planned starts, each technician-day holds or not on its own, so the ones that hold are routed
        // and the rest listed; only repeated or unassigned appointments leave the whole day without routes. Untimed stops
        // cannot be counted, so a day that does not hold reports no buffer count.
        if (!result.feasible() && (!kept || !result.coverageHolds()))
            return new RouteEvaluation(false, Required.value(List.of()), prepared.skipped(), result.costCents(), Math.toIntExact(result.overtimeMinutes()), null,
                    kept ? Required.value(List.<UnheldTechnicianDay>of()) : null);
        List<PlannedRoute> routes = new ArrayList<>();
        List<UnheldTechnicianDay> unheld = new ArrayList<>();
        for (TechRoute route : plan.getRoutes()) {
            RouteEvaluator.UnheldReason reason = result.unheld().get(route.getId());
            if (reason != null) {
                unheld.add(new UnheldTechnicianDay(route.getId(), request.serviceDate(), UnheldReason.valueOf(reason.name())));
                continue;
            }
            List<PlannedStop> stops = new ArrayList<>();
            for (int index = 0; index < route.getVisits().size(); index++) {
                PlanVisit visit = Required.value(route.getVisits().get(index));
                Instant start = Required.value(result.arrivals().get(visit.getId()), "arrival for " + visit.getId());
                stops.add(PublicResponses.stop(plan, visit, index, start));
            }
            routes.add(new PlannedRoute(route.getId(), request.serviceDate(), Required.value(List.copyOf(stops)), PublicResponses.lunch(route, result)));
        }
        return new RouteEvaluation(result.feasible(), Required.value(List.copyOf(routes)), prepared.skipped(), result.costCents(), Math.toIntExact(result.overtimeMinutes()),
                result.feasible() ? PublicResponses.stopsInsideBuffer(plan, routes) : null, kept ? Required.value(List.copyOf(unheld)) : null);
    }
}
