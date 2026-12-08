package dev.waterflex.scheduler.api;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.CalculationJson;
import dev.waterflex.scheduler.MetroRouting;
import dev.waterflex.scheduler.RoadClient;
import dev.waterflex.scheduler.RoadPoint;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.SearchAdmission;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import org.jspecify.annotations.NonNull;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;

/**
 * The unpaid lunch break at the API boundary (spec 1.13.0): validation of the technician-day's lunch, the explicit
 * absence of one, and the lunch each evaluated route reports. The example snapshot's shifts run 08:00 to 17:00 Central
 * (13:00 to 22:00 UTC); tech-2 is away from 12:00 to 13:00 Central (17:00 to 18:00 UTC).
 */
class LunchBreakApiTest {
    private static final DailyPreparation.AddressLocator LOCATOR = _ -> new RoadPoint(41.2587, -95.9378);

    private static RouteEvaluations evaluations() {
        RoadClient roads = mock(RoadClient.class, invocation -> {
            String method = invocation.getMethod().getName();
            if (method.equals("activeIdentity")) return "omaha-map-v7";
            if (!method.equals("matrix")) throw new AssertionError("Unexpected routing call " + method);
            Map<String, RoadPoint> points = Required.value(invocation.getArgument(0));
            Map<String, RoadClient.Leg> legs = new HashMap<>();
            for (String from : points.keySet()) for (String to : points.keySet())
                legs.put(from + ">" + to, from.equals(to) ? new RoadClient.Leg(0, 0) : new RoadClient.Leg(600, 1000));
            return legs;
        });
        return new RouteEvaluations(new MetroRouting(Required.value(Map.of("omaha", "http://a:1")), _ -> roads), LOCATOR, new SearchAdmission(2, 16));
    }

    /** The example evaluation request with each technician-day changed by its index. */
    private static String request(Consumer<@NonNull ObjectNode> first, Consumer<@NonNull ObjectNode> second) {
        ObjectNode root = (ObjectNode) Required.value(CalculationJson.tree(PublicApiContractTest.example("RouteEvaluationRequest")));
        ArrayNode days = (ArrayNode) root.path("snapshot").path("technicianDays");
        first.accept(Required.value((ObjectNode) days.get(0)));
        second.accept(Required.value((ObjectNode) days.get(1)));
        return Required.value(root.toString());
    }
    private static Consumer<@NonNull ObjectNode> lunch(String earliest, String latestEnd, int minutes) {
        return lunch(earliest, latestEnd, minutes, "LUNCH_THEN_DRIVE");
    }
    private static Consumer<@NonNull ObjectNode> lunch(String earliest, String latestEnd, int minutes, String order) {
        return day -> day.putObject("lunch").put("earliestStart", earliest).put("latestEnd", latestEnd).put("durationMinutes", minutes).put("order", order);
    }
    private static Consumer<@NonNull ObjectNode> none() { return _ -> { }; }

    @Test void outOfRangeOrMissingFieldsAreRefusedByName() {
        Instant eleven = Required.value(Instant.parse("2026-10-12T16:00:00Z")), one = Required.value(Instant.parse("2026-10-12T18:00:00Z"));
        var first = PublicTypes.LunchOrder.LUNCH_THEN_DRIVE;
        assertDoesNotThrow(() -> new PublicTypes.LunchBreak(eleven, one, 60, first));
        assertDoesNotThrow(() -> new PublicTypes.LunchBreak(eleven, one, 120, PublicTypes.LunchOrder.DRIVE_THEN_LUNCH));
        assertThrows(IllegalArgumentException.class, () -> new PublicTypes.LunchBreak(eleven, one, 0, first));
        assertThrows(IllegalArgumentException.class, () -> new PublicTypes.LunchBreak(eleven, one, 121, first), "longer than its window");
        assertThrows(IllegalArgumentException.class, () -> new PublicTypes.LunchBreak(one, eleven, 30, first), "ends before it starts");
        // A missing value is an error, never read as zero, as no lunch or as either order.
        String order = ",\"order\":\"LUNCH_THEN_DRIVE\"";
        for (String missing : List.of("{}", "{\"latestEnd\":\"2026-10-12T18:00:00Z\",\"durationMinutes\":60" + order + "}",
                "{\"earliestStart\":\"2026-10-12T16:00:00Z\",\"durationMinutes\":60" + order + "}",
                "{\"earliestStart\":\"2026-10-12T16:00:00Z\",\"latestEnd\":\"2026-10-12T18:00:00Z\"" + order + "}",
                "{\"earliestStart\":\"2026-10-12T16:00:00Z\",\"latestEnd\":\"2026-10-12T18:00:00Z\",\"durationMinutes\":null" + order + "}",
                "{\"earliestStart\":\"2026-10-12T16:00:00Z\",\"latestEnd\":\"2026-10-12T18:00:00Z\",\"durationMinutes\":60}",
                "{\"earliestStart\":\"2026-10-12T16:00:00Z\",\"latestEnd\":\"2026-10-12T18:00:00Z\",\"durationMinutes\":60,\"order\":null}")) {
            String json = Required.value(missing);
            var failure = assertThrows(IllegalArgumentException.class, () -> CalculationJson.readOmittable(json, PublicTypes.LunchBreak.class), json);
            Throwable cause = failure;
            while (cause.getCause() != null && cause.getCause() != cause) cause = Required.value(cause.getCause());
            assertTrue(String.valueOf(cause.getMessage()).contains("technicianDay.lunch."), json + ": " + cause.getMessage());
        }
    }

    @Test void aLunchOutsideTheShiftOrOverAnAbsenceIsRefused() {
        // Before the 08:00 Central shift start.
        var early = evaluations().evaluate("acme", request(lunch("2026-10-12T12:30:00Z", "2026-10-12T14:30:00Z", 60), none()));
        assertEquals(400, early.status(), early.json());
        assertTrue(early.json().contains("technicianDay.lunch must lie inside technicianDay.shift"), early.json());
        // Over tech-2's absence from noon to 13:00 Central.
        var absent = evaluations().evaluate("acme", request(none(), lunch("2026-10-12T16:30:00Z", "2026-10-12T18:30:00Z", 60)));
        assertEquals(400, absent.status(), absent.json());
        assertTrue(absent.json().contains("technicianDay.lunch must not overlap technicianDay.absences"), absent.json());
        // An unknown field inside the lunch is refused like any other.
        var unknown = evaluations().evaluate("acme", Required.value(request(lunch("2026-10-12T16:00:00Z", "2026-10-12T18:30:00Z", 60), none())
                .replace("\"durationMinutes\":60", "\"durationMinutes\":60,\"paid\":false")));
        assertEquals(400, unknown.status(), unknown.json());
        // An order outside the two is refused, never read as the nearest one.
        for (String name : List.of("EITHER", "lunch_then_drive", "")) {
            String order = Required.value(name);
            var refused = evaluations().evaluate("acme", request(lunch("2026-10-12T16:00:00Z", "2026-10-12T18:30:00Z", 60, order), none()));
            assertEquals(400, refused.status(), order + ": " + refused.json());
        }
    }

    /**
     * Both orders give each route a lunch with the drive on the side the order names. Every road takes ten minutes:
     * after lunch then drive, the next job starts at least one drive after the lunch ends; after drive then lunch, the
     * lunch starts at least one drive after the job before it ends.
     */
    @Test void theLunchOrderPutsTheDriveOnItsSide() {
        for (String name : List.of("LUNCH_THEN_DRIVE", "DRIVE_THEN_LUNCH")) {
            String order = Required.value(name);
            var reply = evaluations().evaluate("acme", request(lunch("2026-10-12T16:00:00Z", "2026-10-12T18:30:00Z", 60, order),
                    lunch("2026-10-12T18:00:00Z", "2026-10-12T20:00:00Z", 60, order)));
            assertEquals(200, reply.status(), order + ": " + reply.json());
            var evaluation = PublicRequests.read(reply.json(), PublicResponses.RouteEvaluation.class);
            assertTrue(evaluation.feasible(), order);
            for (PublicResponses.PlannedRoute route : evaluation.routes()) {
                var lunch = Required.value(route.lunch(), order + " lunch for " + route.technicianId());
                for (PublicResponses.PlannedStop stop : route.stops()) {
                    if (order.equals("LUNCH_THEN_DRIVE") && !stop.plannedStart().isBefore(lunch.end()))
                        assertFalse(stop.plannedStart().isBefore(lunch.end().plusSeconds(600)), order + ": " + stop + " after " + lunch);
                    if (order.equals("DRIVE_THEN_LUNCH") && !stop.plannedEnd().isAfter(lunch.start()))
                        assertFalse(lunch.start().isBefore(stop.plannedEnd().plusSeconds(600)), order + ": " + lunch + " after " + stop);
                }
            }
        }
    }

    @Test void evaluatedRoutesReportTheirLunchOnlyWhenTheDayHasOne() {
        // tech-1: an hour between 11:00 and 13:30 Central. tech-2: an hour after its absence, from 13:00 (touching it).
        var reply = evaluations().evaluate("acme", request(lunch("2026-10-12T16:00:00Z", "2026-10-12T18:30:00Z", 60),
                lunch("2026-10-12T18:00:00Z", "2026-10-12T20:00:00Z", 60)));
        assertEquals(200, reply.status(), reply.json());
        var evaluation = PublicRequests.read(reply.json(), PublicResponses.RouteEvaluation.class);
        assertTrue(evaluation.feasible());
        for (PublicResponses.PlannedRoute route : evaluation.routes()) {
            var lunch = Required.value(route.lunch(), "lunch for " + route.technicianId());
            assertEquals(3600, java.time.Duration.between(lunch.start(), lunch.end()).getSeconds());
            Instant earliest = Required.value(Instant.parse(route.technicianId().equals("tech-1") ? "2026-10-12T16:00:00Z" : "2026-10-12T18:00:00Z"));
            Instant latestEnd = Required.value(Instant.parse(route.technicianId().equals("tech-1") ? "2026-10-12T18:30:00Z" : "2026-10-12T20:00:00Z"));
            assertFalse(lunch.start().isBefore(earliest), route.toString());
            assertFalse(lunch.end().isAfter(latestEnd), route.toString());
            // No job overlaps the lunch.
            for (PublicResponses.PlannedStop stop : route.stops())
                assertTrue(!stop.plannedEnd().isAfter(lunch.start()) || !stop.plannedStart().isBefore(lunch.end()), stop + " overlaps " + lunch);
        }

        var without = evaluations().evaluate("acme", request(none(), day -> day.putNull("lunch")));
        assertEquals(200, without.status(), without.json());
        assertFalse(without.json().contains("\"lunch\""), "a day without a lunch reports none: " + without.json());
    }

    /**
     * keepPlannedStarts (spec 1.13.0) keeps every appointment where the snapshot plans it and places only the lunch: the
     * day is timed once, its starts written back as a host stores them, and then evaluated under either order. The stops
     * come back exactly as planned and each lunch sits in its window with the drive on its order's side.
     */
    @Test void keptPlannedStartsMoveOnlyTheLunch() throws Exception {
        String timedJson = request(lunch("2026-10-12T16:00:00Z", "2026-10-12T18:30:00Z", 60), lunch("2026-10-12T18:00:00Z", "2026-10-12T20:00:00Z", 60));
        var timed = evaluations().evaluate("acme", timedJson);
        assertEquals(200, timed.status(), timed.json());
        Map<String, Instant> planned = new HashMap<>();
        for (PublicResponses.PlannedRoute route : PublicRequests.read(timed.json(), PublicResponses.RouteEvaluation.class).routes())
            for (PublicResponses.PlannedStop stop : route.stops()) planned.put(stop.appointmentId(), stop.plannedStart());
        assertFalse(planned.isEmpty());
        for (String name : List.of("LUNCH_THEN_DRIVE", "DRIVE_THEN_LUNCH")) {
            String order = Required.value(name);
            ObjectNode root = (ObjectNode) Required.value(CalculationJson.tree(request(lunch("2026-10-12T16:00:00Z", "2026-10-12T18:30:00Z", 60, order),
                    lunch("2026-10-12T18:00:00Z", "2026-10-12T20:00:00Z", 60, order))));
            for (var appointment : root.path("snapshot").path("appointments"))
                ((ObjectNode) appointment).put("plannedStart", Required.value(planned.get(appointment.path("id").asText()), "timed start").toString());
            root.put("keepPlannedStarts", true);
            var reply = evaluations().evaluate("acme", Required.value(root.toString()));
            assertEquals(200, reply.status(), order + ": " + reply.json());
            var evaluation = PublicRequests.read(reply.json(), PublicResponses.RouteEvaluation.class);
            assertTrue(evaluation.feasible(), order);
            // Kept at planned starts, the list is present even when every technician-day holds: empty.
            assertEquals(List.of(), evaluation.unheldTechnicianDays(), order);
            for (PublicResponses.PlannedRoute route : evaluation.routes()) {
                var lunch = Required.value(route.lunch(), order + " lunch for " + route.technicianId());
                for (PublicResponses.PlannedStop stop : route.stops()) {
                    assertEquals(planned.get(stop.appointmentId()), stop.plannedStart(), order + ": " + stop);
                    assertTrue(!stop.plannedEnd().isAfter(lunch.start()) || !stop.plannedStart().isBefore(lunch.end()), stop + " overlaps " + lunch);
                }
            }
        }
    }

    /**
     * Kept at its planned starts, one technician-day without room for its lunch does not hide the others: tech-1's lunch
     * window leaves no place beside its one job, so tech-1 is listed with NO_ROOM_FOR_LUNCH and tech-2 is still routed
     * at its planned start. Timed again, the same snapshot answers as before 1.13.0, with no routes and no list.
     */
    @Test void keptStartsAnswerEachTechnicianDayOnItsOwn() throws Exception {
        var timed = PublicRequests.read(evaluations().evaluate("acme", request(none(), none())).json(), PublicResponses.RouteEvaluation.class);
        Map<String, Instant> planned = new HashMap<>();
        for (PublicResponses.PlannedRoute route : timed.routes()) for (PublicResponses.PlannedStop stop : route.stops()) planned.put(stop.appointmentId(), stop.plannedStart());
        ObjectNode root = (ObjectNode) Required.value(CalculationJson.tree(request(none(), none())));
        for (var appointment : root.path("snapshot").path("appointments"))
            ((ObjectNode) appointment).put("plannedStart", Required.value(planned.get(appointment.path("id").asText()), "timed start").toString());
        // tech-1's only job: a 60-minute lunch that must start within five minutes of the job's start fits nowhere.
        Instant job = Required.value(planned.get("appt-7"), "appt-7 start");
        ((ObjectNode) root.path("snapshot").path("technicianDays").get(0)).putObject("lunch").put("earliestStart", job.minusSeconds(300).toString())
                .put("latestEnd", job.plusSeconds(3900).toString()).put("durationMinutes", 60).put("order", "LUNCH_THEN_DRIVE");
        String retimedJson = Required.value(root.toString());
        root.put("keepPlannedStarts", true);
        var reply = evaluations().evaluate("acme", Required.value(root.toString()));
        assertEquals(200, reply.status(), reply.json());
        var kept = PublicRequests.read(reply.json(), PublicResponses.RouteEvaluation.class);
        assertFalse(kept.feasible());
        assertEquals(List.of(new PublicResponses.UnheldTechnicianDay("tech-1", Required.value(java.time.LocalDate.parse("2026-10-12")),
                PublicResponses.UnheldReason.NO_ROOM_FOR_LUNCH)), kept.unheldTechnicianDays());
        assertEquals(1, kept.routes().size(), reply.json());
        PublicResponses.PlannedRoute other = Required.value(kept.routes().getFirst());
        assertEquals("tech-2", other.technicianId());
        for (PublicResponses.PlannedStop stop : other.stops()) assertEquals(planned.get(stop.appointmentId()), stop.plannedStart());
        assertNull(kept.stopsInsideBuffer());

        var again = evaluations().evaluate("acme", retimedJson);
        assertEquals(200, again.status(), again.json());
        assertFalse(again.json().contains("unheldTechnicianDays"), "timed again, no list: " + again.json());
    }

    @Test void keepPlannedStartsIsABooleanOrAbsent() {
        String body = request(none(), none());
        for (String value : List.of("\"yes\"", "1", "{}")) {
            var refused = evaluations().evaluate("acme", Required.value(body.substring(0, body.length() - 1) + ",\"keepPlannedStarts\":" + value + "}"));
            assertEquals(400, refused.status(), value + ": " + refused.json());
        }
        for (String value : List.of("false", "null")) {
            var accepted = evaluations().evaluate("acme", Required.value(body.substring(0, body.length() - 1) + ",\"keepPlannedStarts\":" + value + "}"));
            assertEquals(200, accepted.status(), value + ": " + accepted.json());
        }
    }

    @Test void aDayWithoutLunchKeepsItsJsonAsBefore() {
        var snapshot = PublicRequests.read(PublicApiContractTest.example("RouteEvaluationRequest"), PublicRequests.RouteEvaluationRequest.class).snapshot();
        PublicTypes.TechnicianDay day = Required.value(snapshot.technicianDays().getFirst());
        assertNull(day.lunch());
        assertNull(day.engineLunch());
        assertFalse(CalculationJson.write(day).contains("lunch"), "the canonical snapshot of a day without a lunch is unchanged");
    }
}
