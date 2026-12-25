package dev.waterflex.scheduler.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.MetroRouting;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.RoadClient;
import dev.waterflex.scheduler.RoadPoint;
import dev.waterflex.scheduler.SearchAdmission;
import java.io.IOException;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import static dev.waterflex.scheduler.api.MadeUpRequests.*;
import static org.mockito.Mockito.mock;

/**
 * Keeps {@code scheduler-rs/fixtures/routes.jsonl} equal to what this scheduler answers to the same made-up requests to
 * evaluate routes, to draw them and to find places for a job in them. The Rust service's {@code java_routes} test must
 * answer every one of them the same way. After an intended change, write the file again with
 * {@code ./mvnw -pl scheduler-service -am test -Dtest=RouteFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write}.
 * {@code -Dengine.fixtures.count} and {@code -Dengine.fixtures.file} write a larger set somewhere else.
 */
class RouteFixtureTest {
    private static final int COMMITTED = 120;
    private static final ObjectMapper JSON = new ObjectMapper();

    private final MetroRouting routing = mock(MetroRouting.class, _ -> roads());
    private final SearchAdmission admission = new SearchAdmission(1, 8);
    private final RouteEvaluations evaluations = new RouteEvaluations(routing, MadeUpRequests::locate, admission);
    private final RouteGeometries geometries = new RouteGeometries(routing, MadeUpRequests::locate, admission);
    private final RouteInsertions insertions = new RouteInsertions(routing, MadeUpRequests::locate, 1);

    @Test void theCommittedAnswersAreJavas() throws IOException { check("routes.jsonl", COMMITTED, this::lines); }

    private String lines(int count) throws IOException {
        StringBuilder lines = new StringBuilder();
        for (int example = 0; example < count; example++) {
            // Seeds next to each other would all begin with the same number.
            Random random = new Random(example * 0x9E3779B97F4A7C15L);
            String call = pick(random, "evaluate", "evaluate", "geometry", "insertions", "insertions");
            ObjectNode request = request(random, false), snapshot = (ObjectNode) Required.value(request.get("snapshot"));
            request.remove("requestId");
            for (JsonNode day : Required.value(snapshot.get("technicianDays"))) takeTimeOff((ObjectNode) Required.value(day), snapshot, random);
            if (call.equals("insertions")) {
                request.remove("serviceDate");
                if (random.nextInt(4) == 0) repeatLater(snapshot, 1 + random.nextInt(20));
                askForPlaces(request, snapshot, random);
            } else switch (random.nextInt(4)) {
                case 0 -> { }
                case 1 -> request.set("keepPlannedStarts", random.nextBoolean() ? request.nullNode() : request.booleanNode(false));
                default -> request.put("keepPlannedStarts", true);
            }
            String body = body(request, random.nextInt(4) == 0, random);
            DailyProposals.Reply reply;
            try {
                reply = switch (call) {
                    case "evaluate" -> evaluations.evaluate("tenant", body);
                    case "geometry" -> geometries.draw("tenant", body);
                    default -> insertions.insert("tenant", body);
                };
            }
            // This scheduler fails when nobody works, and when a technician and an appointment share an ID.
            catch (IllegalArgumentException | IllegalStateException failed) { continue; }
            ObjectNode line = Required.value(JSON.createObjectNode());
            line.put("name", "request-" + example).put("call", call).put("body", body).put("status", reply.status()).put("answer", reply.json());
            lines.append(JSON.writeValueAsString(line)).append('\n');
        }
        return Required.value(lines.toString());
    }

    /** Gives most technicians without a lunch an hour or so off in the middle of the day. */
    private static void takeTimeOff(ObjectNode day, ObjectNode snapshot, Random random) {
        if (day.path("lunch").isObject() || random.nextInt(4) == 0) return;
        int start = 480 + random.nextInt(18) * 15;
        window(Required.value(((ArrayNode) Required.value(day.get("absences"))).addObject()), null, midnight(day, snapshot), start, start + 15 + random.nextInt(4) * 15, random);
    }

    private static ZonedDateTime midnight(JsonNode day, ObjectNode snapshot) {
        return Required.value(LocalDate.parse(day.path("serviceDate").asText()).atStartOfDay(ZoneId.of(snapshot.path("timeZone").asText())));
    }

    /** Adds the same technician-days once more, this many days later and with appointments of their own. */
    private static void repeatLater(ObjectNode snapshot, int days) {
        for (String name : List.of("technicianDays", "appointments")) {
            ArrayNode all = (ArrayNode) Required.value(snapshot.get(name));
            for (JsonNode each : List.copyOf(all.valueStream().toList())) {
                ObjectNode later = (ObjectNode) Required.value(moved(Required.value(each), days));
                if (name.equals("appointments")) later.put("id", later.path("id").asText() + "-later");
                all.add(later);
            }
        }
    }

    /** The same value with every date and instant in it this many days later. */
    private static JsonNode moved(JsonNode value, int days) {
        JsonNode copy = Required.value(value.deepCopy());
        if (copy instanceof ObjectNode object) object.properties().forEach(field -> field.setValue(moved(Required.value(field.getValue()), days)));
        else if (copy instanceof ArrayNode array) for (int index = 0; index < array.size(); index++) array.set(index, moved(Required.value(array.get(index)), days));
        else if (copy.isTextual() && copy.textValue().matches("\\d{4}-\\d\\d-\\d\\d.*")) {
            String text = Required.value(copy.textValue());
            return Required.value(JSON.getNodeFactory().textNode(LocalDate.parse(text.substring(0, 10)).plusDays(days) + text.substring(10)));
        }
        return copy;
    }

    private static void askForPlaces(ObjectNode request, ObjectNode snapshot, Random random) {
        ObjectNode job = Required.value(request.putObject("job").put("id", "job").put("serviceId", pick(random, SERVICES)).put("durationMinutes", 15 + random.nextInt(6) * 15));
        place(Required.value(job.putObject("location")), random);
        JsonNode day = snapshot.path("technicianDays").path(0);
        if (random.nextInt(3) == 0 && day.isObject()) {
            int start = 480 + random.nextInt(24) * 15;
            window(job, "window", midnight(day, snapshot), start, start + 60 + random.nextInt(4) * 60, random);
        } else if (random.nextBoolean()) job.putNull("window");
        request.put("windowMinutes", 60 * (1 + random.nextInt(8))).put("startStepMinutes", Required.value(List.of(15, 30, 60, 60, 60).get(random.nextInt(5)))).put("routes", random.nextInt(4) == 0);
    }

    /** The made-up roads, and a straight line for each of them. */
    private static RoadClient roads() {
        return mock(RoadClient.class, call -> switch (call.getMethod().getName()) {
            case "activeIdentity" -> "made-up";
            case "matrix" -> matrix(Required.value(call.getArgument(0)));
            case "sparse" -> {
                List<RoadClient.Pair> pairs = Required.value(call.getArgument(0));
                Map<String, RoadClient.Leg> legs = new HashMap<>();
                for (RoadClient.Pair pair : pairs) {
                    RoadClient.Leg leg = road(pair.origin(), pair.destination());
                    if (leg != null) legs.put(pair.id(), leg);
                }
                yield legs;
            }
            case "routeGeometry" -> line(Required.value(call.getArgument(0)));
            default -> throw new AssertionError("Unexpected routing call " + call.getMethod().getName());
        });
    }

    private static JsonNode line(List<RoadPoint> path) {
        ObjectNode answer = Required.value(JSON.createObjectNode());
        ArrayNode legs = answer.putArray("legs");
        for (int index = 1; index < path.size(); index++) {
            RoadPoint from = Required.value(path.get(index - 1)), to = Required.value(path.get(index));
            RoadClient.Leg road = road(from, to);
            ObjectNode leg = legs.addObject().put("seconds", road == null ? 0 : road.seconds()).put("meters", road == null ? 0 : road.meters());
            ArrayNode positions = leg.putObject("geometry").put("type", "LineString").putArray("coordinates");
            for (RoadPoint point : List.of(from, to)) positions.addArray().add(near(point.lng())).add(near(point.lat()));
        }
        return answer;
    }

    /** The coordinate as roads are looked up. */
    private static double near(double degrees) { return Double.parseDouble(String.format(Locale.ROOT, "%.5f", degrees)); }
}
