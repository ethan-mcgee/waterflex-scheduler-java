package dev.waterflex.scheduler.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.CalculationTransport;
import dev.waterflex.scheduler.MetroRouting;
import dev.waterflex.scheduler.Monetary;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.RoadClient;
import dev.waterflex.scheduler.RoadPoint;
import dev.waterflex.scheduler.SearchAdmission;
import dev.waterflex.scheduler.optimizer.*;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.*;
import java.util.*;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * Keeps {@code scheduler-rs/fixtures/proposals.jsonl} equal to what this scheduler answers to the same made-up requests,
 * sound ones and spoiled ones, when its search only finds the current routes again. The Rust service's
 * {@code java_proposals} test must answer every one of them the same way, so a change to how either side reads, checks or
 * writes them fails one of the two tests. After an intended change, write the file again with
 * {@code ./mvnw -pl scheduler-service -am test -Dtest=ProposalFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write}.
 * {@code -Dengine.fixtures.count} and {@code -Dengine.fixtures.file} write a larger set somewhere else.
 */
class ProposalFixtureTest {
    private static final int COMMITTED = 150;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final JsonNodeFactory NODES = Required.value(JsonNodeFactory.instance);
    private static final Clock CLOCK = Required.value(Clock.fixed(Instant.parse("2026-10-11T12:00:00Z"), ZoneOffset.UTC));
    private static final String[] ZONES = {"America/Chicago", "America/Chicago", "America/Los_Angeles", "US/Central", "UTC"};
    private static final String[] SERVICES = {"softener-install", "softener-service", "ro \"4 stage\""};
    private static final String[] NAMES = {"tech-1", "tech-2", "Zoë", "tech \"3\"", "back\\slash", "a/b", "two\nlines", "😀", "tab\tin", "\u0001\u007f\u2028x"};
    private static final String[] SPACES = {" ", "  ", "\n", "\t", "\r\n    "};
    /** What a search can say of a plan that is taken, and of one that is not. */
    private static final String[] TAKEN = {"COST_REDUCTION", "FAIRNESS_IMPROVEMENT", "OVERTIME_REDUCTION", "BUFFER_IMPROVEMENT"},
            REFUSED = {"NO_POLICY_IMPROVEMENT", "FAIRNESS_REGRESSION_WITHIN_ALLOWANCE", "OVERTIME_PROHIBITED"};

    private @Nullable String digest;
    private final DailyProposals scheduler = scheduler();

    @Test void theCommittedAnswersAreJavas() throws IOException {
        Path committed = Path.of("..", "scheduler-rs", "fixtures", "proposals.jsonl");
        if (!"write".equals(System.getProperty("engine.fixtures"))) {
            assertEquals(Files.readString(committed), lines(COMMITTED), "the Rust service's fixtures are not what Java answers now");
            return;
        }
        Path file = Path.of(Required.value(System.getProperty("engine.fixtures.file", committed.toString())));
        Files.createDirectories(Required.value(file.toAbsolutePath().getParent()));
        Files.writeString(file, lines(Integer.getInteger("engine.fixtures.count", COMMITTED)));
    }

    private String lines(int count) throws IOException {
        StringBuilder lines = new StringBuilder();
        for (int example = 0; example < count; example++) {
            // Seeds next to each other would all begin with the same number.
            Random random = new Random(example * 0x9E3779B97F4A7C15L);
            boolean repair = random.nextInt(4) == 0, spoiled = random.nextInt(3) == 0;
            ObjectNode request = request(random, repair);
            if (spoiled) spoil(request, random);
            StringBuilder text = new StringBuilder();
            write(request, random, text);
            if (spoiled && random.nextInt(5) == 0) garble(text, random);
            String body = received(Required.value(text.toString()));
            digest = null;
            DailyProposals.Reply reply = repair ? scheduler.repair("tenant", body) : scheduler.create("tenant", body);
            // This scheduler fails when nobody works, and when a technician and an appointment share an ID.
            if (reply.status() == 500) continue;
            ObjectNode line = Required.value(JSON.createObjectNode());
            line.put("name", "request-" + example).put("repair", repair).put("body", body).put("digest", digest).put("status", reply.status())
                    .put("answer", reply.json().replaceAll("prop-[0-9a-f-]{36}", "prop-00000000-0000-4000-8000-000000000000"));
            lines.append(JSON.writeValueAsString(line)).append('\n');
        }
        return Required.value(lines.toString());
    }

    /** The scheduler on made-up roads, with a store that only notes the request's digest and a search that returns the plan it was given. */
    private DailyProposals scheduler() {
        PublicApiStore store = mock(PublicApiStore.class, call -> {
            if (!call.getMethod().getName().equals("claim")) return RETURNS_DEFAULTS.answer(call);
            digest = call.getArgument(3);
            return new PublicApiStore.Started("owner");
        });
        RoadClient roads = mock(RoadClient.class, call -> switch (call.getMethod().getName()) {
            case "activeIdentity" -> "made-up";
            case "matrix" -> matrix(Required.value(call.getArgument(0)));
            default -> throw new AssertionError("Unexpected routing call " + call.getMethod().getName());
        });
        CalculationTransport search = new CalculationTransport() {
            @Override public DailyCalculation.Result daily(DayPlan plan, SchedulingPolicy.Rules policy, DailySolver solver, DailyCalculation.Allocation allocation) {
                boolean repair = plan.getMode() == DayPlan.Mode.REPAIR;
                int pick = number(Required.value(plan.getVisits().getFirst().getWindowStart().toString()), 24);
                boolean taken = repair ? DailyCalculation.valid(plan) : pick % 2 == 0;
                String reason = repair ? taken ? "Repair feasible" : "Repair infeasible" : Required.value(taken ? TAKEN[pick / 2 % 4] : REFUSED[pick / 2 % 3]);
                return new DailyCalculation.Result(plan, plan, taken, reason, 0, new DailySolver.Diagnostics("none", "", Required.value(List.of()), null));
            }
        };
        return new DailyProposals(store, mock(MetroRouting.class, _ -> roads), ProposalFixtureTest::locate, search, mock(DailySolvers.class),
                new SearchAdmission(1, 8), new RunningRequests(), mock(DailyJobs.class), mock(DailyQueue.class), CLOCK);
    }

    /** A number below {@code limit} that follows from the text. The Rust test makes up the same roads and addresses with it (FNV-1a). */
    private static int number(String text, int limit) {
        int hash = 0x811c9dc5;
        for (byte each : text.getBytes(StandardCharsets.UTF_8)) hash = (hash ^ each & 0xff) * 0x01000193;
        return Integer.remainderUnsigned(hash, limit);
    }

    /** The road between two points as roads are looked up; one in a hundred is missing. */
    private static RoadClient.@Nullable Leg road(RoadPoint from, RoadPoint to) {
        String pair = Required.value(String.format(Locale.ROOT, "%.5f,%.5f>%.5f,%.5f", from.lat(), from.lng(), to.lat(), to.lng()));
        return number(pair + "?", 100) == 0 ? null : new RoadClient.Leg(60 + number(pair, 1500), 500 + number(pair + "m", 30_000));
    }

    private static Map<String, RoadClient.Leg> matrix(Map<String, RoadPoint> points) {
        Map<String, RoadClient.Leg> legs = new HashMap<>();
        for (var from : points.entrySet()) for (var to : points.entrySet()) {
            RoadClient.Leg leg = road(Required.value(from.getValue()), Required.value(to.getValue()));
            if (leg != null) legs.put(from.getKey() + ">" + to.getKey(), leg);
        }
        return legs;
    }

    /** Where an address is, unless its street has no number. */
    private static @Nullable RoadPoint locate(PublicTypes.Address address) {
        String line = address.line1();
        return Character.isDigit(line.charAt(0)) ? new RoadPoint((4_100_000 + number(line, 50_000)) / 1e5, -(9_600_000 + number(line + address.postalCode(), 50_000)) / 1e5) : null;
    }

    /** A day built around routes that mostly work: each window opens around the time the technician would come by. */
    private static ObjectNode request(Random random, boolean repair) {
        ObjectNode request = Required.value(NODES.objectNode()), snapshot = Required.value(NODES.objectNode());
        LocalDate date = LocalDate.parse("2026-10-12").plusDays(random.nextInt(40));
        String zone = ZONES[random.nextInt(ZONES.length)];
        request.put("requestId", new UUID(random.nextLong(), random.nextLong()).toString());
        if (!repair) request.put("serviceDate", date.toString());
        request.set("snapshot", snapshot);
        String share = pick(random, "0", "0.1", "0.15", "0.333333333333"); int extra = random.nextInt(4);
        snapshot.put("metroId", "omaha").put("timeZone", zone);
        ObjectNode rates = snapshot.putObject("rates").put("regularHourly", pick(random, "0", "20", "31.2575")).put("overtimeHourly", "45.5")
                .put("mileagePerMile", pick(random, "0.67", "0.6725", "0")).put("travelBufferPct", share).put("travelBufferMinutes", extra);
        switch (random.nextInt(4)) {
            case 0 -> { }
            case 1 -> rates.putNull("arrivalBuffer");
            default -> rates.putObject("arrivalBuffer").put("percent", 25).put("minMinutes", random.nextBoolean() ? 0 : 15).put("maxMinutes", random.nextInt(4) * 30 + 15);
        }
        if (rates.path("arrivalBuffer").isObject() && random.nextInt(6) == 0) rates.putObject("arrivalBuffer").put("percent", 0).put("minMinutes", 0).put("maxMinutes", 0);
        ObjectNode policy = snapshot.putObject("policy").put("fairnessBudget", pick(random, "0", "0.02", "1")).put("dailySearch", pick(random, "TABU", "TABU_KOPT", "TABU_KOPT_SIZE_3"))
                .put("costSearchSeconds", 5 + random.nextInt(100)).put("fairnessSearchSeconds", random.nextInt(100)).put("bookingDeadlineMs", 5000).put("regularWindowThreshold", 2);
        if (random.nextBoolean()) policy.put("bookingRefinementMs", 1000);
        if (random.nextBoolean()) policy.put("unimprovedSearchSeconds", 1 + random.nextInt(5));
        ArrayNode technicians = snapshot.putArray("technicians"), days = snapshot.putArray("technicianDays"), appointments = snapshot.putArray("appointments");
        List<String> names = new ArrayList<>(List.of(NAMES)); Collections.shuffle(names, random);
        ZonedDateTime midnight = Required.value(date.atStartOfDay(ZoneId.of(zone)));
        for (int count = 1 + random.nextInt(3), index = 0; index < count; index++) {
            String name = names.get(index);
            ArrayNode skills = technicians.addObject().put("id", name).putArray("qualifications");
            for (String service : SERVICES) if (random.nextInt(12) != 0) skills.add(service);
            if (index > 0 && random.nextInt(10) == 0) continue;
            int start = 420 + random.nextInt(9) * 15, end = start + 480 + random.nextInt(5) * 15;
            long before = random.nextInt(3) == 0 ? random.nextInt(1_000_000_000) : random.nextInt(1000) * 1_000_000L;
            ObjectNode day = Required.value(days.addObject().put("technicianId", name).put("serviceDate", date.toString())
                    .put("lastModified", instant(Required.value(CLOCK.instant().minusNanos(before).atZone(ZoneOffset.UTC)), 0, random)));
            window(day, "shift", midnight, start, end, random);
            ArrayNode absences = day.putArray("absences");
            RoadPoint from = place(Required.value(day.putObject("start")), random), to = random.nextInt(3) == 0 ? place(Required.value(day.putObject("end")), random) : from;
            if (to == from) day.set("end", day.get("start").deepCopy());
            day.put("maxPaidMinutes", random.nextInt(4) == 0 ? 240 + random.nextInt(240) : 540);
            int lunch = start + 180 + random.nextInt(4) * 15;
            if (random.nextBoolean())
                day.putObject("lunch").put("earliestStart", instant(midnight, lunch, random)).put("latestEnd", instant(midnight, lunch + 60 + random.nextInt(3) * 15, random))
                        .put("durationMinutes", 30 + random.nextInt(2) * 30).put("order", pick(random, "LUNCH_THEN_DRIVE", "DRIVE_THEN_LUNCH"));
            else if (random.nextInt(3) == 0) day.putNull("lunch");
            if (random.nextInt(5) == 0) window(Required.value(absences.addObject()), null, midnight, end - 90, end + random.nextInt(2) * 600, random);
            long clock = start; int sequence = random.nextInt(3); RoadPoint here = from;
            for (int left = random.nextInt(5); left > 0; left--) {
                ObjectNode visit = Required.value(NODES.objectNode()), location = Required.value(NODES.objectNode());
                RoadPoint there = place(location, random);
                RoadClient.Leg leg = here == null || there == null ? null : road(here, there);
                clock += leg == null ? 20 : Monetary.bufferedMinutes(leg.seconds(), new BigDecimal(share), extra);
                long open = clock - random.nextInt(120), length = 20 + random.nextInt(5) * 15;
                visit.put("id", "appt-" + index + left).put("technicianId", name).put("serviceDate", date.toString()).put("serviceId", SERVICES[random.nextInt(SERVICES.length)]).put("durationMinutes", length);
                window(visit, "window", midnight, open, open + 60 + random.nextInt(4) * 60, random);
                visit.set("location", location);
                visit.put("sequence", sequence).put("plannedStart", instant(midnight, clock, random));
                appointments.insert(random.nextInt(appointments.size() + 1), visit);
                clock = Math.max(clock, open) + length + (random.nextInt(5) == 0 ? 60 : 5); sequence += 1 + random.nextInt(3); here = there;
            }
        }
        if (repair) {
            String name = days.isEmpty() ? names.getFirst() : days.get(random.nextInt(days.size())).path("technicianId").textValue();
            ObjectNode absence = Required.value(request.putObject("absence").put("technicianId", name).put("serviceDate", date.toString()));
            int off = 420 + random.nextInt(40) * 15;
            window(absence, "window", midnight, off, off + 60 + random.nextInt(500), random);
        }
        return request;
    }

    /** What arrives of a text that was cut somewhere: half a character becomes a question mark. */
    private static String received(String text) { return new String(text.getBytes(StandardCharsets.UTF_8), StandardCharsets.UTF_8); }

    private static String pick(Random random, String... choices) { return Required.value(choices[random.nextInt(choices.length)]); }

    private static void window(ObjectNode parent, @Nullable String name, ZonedDateTime midnight, long start, long end, Random random) {
        ObjectNode window = name == null ? parent : parent.putObject(name);
        window.put("start", instant(midnight, start, random)).put("end", instant(midnight, end, random));
    }

    /** A moment this many minutes after another, in one of the forms that RFC 3339 has for it. */
    private static String instant(ZonedDateTime from, long minutes, Random random) {
        ZonedDateTime moment = from.plusMinutes(minutes);
        OffsetDateTime shown = (random.nextBoolean() ? moment.withZoneSameInstant(ZoneOffset.UTC) : moment).toOffsetDateTime();
        String text = shown.toLocalDateTime().format(java.time.format.DateTimeFormatter.ISO_LOCAL_DATE_TIME) + shown.getOffset();
        return Required.value(switch (random.nextInt(20)) {
            case 0 -> text.toLowerCase(Locale.ROOT);
            case 1 -> shown.getNano() == 0 ? text.substring(0, 19) + ".000" + text.substring(19) : text;
            case 2 -> text.replace("Z", "+00:00");
            default -> text;
        });
    }

    /** Writes a location by its coordinates, by its address or by both, and returns where it is; null when only a person could tell. */
    private static @Nullable RoadPoint place(ObjectNode location, Random random) {
        int form = random.nextInt(8);
        double lat = (4_100_000_000L + random.nextInt(50_000_000)) / 1e8, lng = -(9_600_000_000L + random.nextInt(50_000_000)) / 1e8;
        if (random.nextInt(4) != 0) { lat = Math.rint(lat * 1e6) / 1e6; lng = Math.rint(lng * 1e6) / 1e6; }
        if (form != 0) location.put("lat", lat).put("lng", lng);
        if (form > 1) return new RoadPoint(lat, lng);
        ObjectNode address = location.putObject("address").put("line1", (random.nextInt(9) == 0 ? "Rural Route" : 100 + random.nextInt(9000)) + " Elm “Sq” St").put("city", "Omaha")
                .put("state", "NE").put("postalCode", "68" + (100 + random.nextInt(100)));
        if (random.nextBoolean()) address.put("line2", "Apt 3");
        return form == 1 ? new RoadPoint(lat, lng) : locate(new PublicTypes.Address(Required.value(address.path("line1").asText()), null, "Omaha", "NE", Required.value(address.path("postalCode").asText())));
    }

    /** The document as some host might write it: fields in any order, spaces between tokens, characters escaped, numbers in other forms. */
    private static void write(JsonNode node, Random random, StringBuilder out) {
        if (random.nextInt(20) == 0) out.append(pick(random, SPACES));
        if (node instanceof ObjectNode object) {
            List<String> names = new ArrayList<>(); object.fieldNames().forEachRemaining(names::add);
            if (random.nextInt(4) == 0) Collections.shuffle(names, random);
            out.append('{');
            for (String name : names) {
                if (out.charAt(out.length() - 1) != '{') out.append(',');
                text(Required.value(name), random, out); out.append(':'); write(Required.value(object.get(name)), random, out);
            }
            out.append('}');
        } else if (node instanceof ArrayNode array) {
            out.append('[');
            for (int index = 0; index < array.size(); index++) { if (index > 0) out.append(','); write(Required.value(array.get(index)), random, out); }
            out.append(']');
        } else if (node.isTextual()) text(Required.value(node.textValue()), random, out);
        else if (node.isDouble() && random.nextInt(4) == 0) {
            BigDecimal exact = new BigDecimal(node.asText());
            out.append(random.nextBoolean() ? exact.toPlainString() + "0" : exact.unscaledValue() + "e" + -exact.scale());
        } else out.append(node);
        if (random.nextInt(20) == 0) out.append(pick(random, SPACES));
    }

    private static void text(String text, Random random, StringBuilder out) {
        out.append('"');
        text.codePoints().forEach(point -> {
            boolean escape = point < ' ' || random.nextInt(60) == 0;
            if (point == '"' || point == '\\' || point == '/' && escape) out.append('\\').appendCodePoint(point);
            else if (point == '\n' && random.nextBoolean()) out.append("\\n");
            else if (escape) for (char half : Character.toChars(point)) out.append(String.format(random.nextBoolean() ? "\\u%04x" : "\\u%04X", (int) half));
            else out.appendCodePoint(point);
        });
        out.append('"');
    }

    /** Changes one value somewhere in the document: mostly to something that the contract refuses, sometimes to something it allows. */
    private static void spoil(ObjectNode request, Random random) {
        List<Runnable> changes = new ArrayList<>();
        gather(request, random, changes);
        changes.get(random.nextInt(changes.size())).run();
    }

    private static void gather(JsonNode parent, Random random, List<Runnable> changes) {
        if (parent instanceof ObjectNode object) {
            object.properties().forEach(field -> {
                String name = Required.value(field.getKey()); JsonNode value = Required.value(field.getValue());
                changes.add(() -> {
                    switch (random.nextInt(8)) {
                        case 0 -> object.remove(name);
                        case 1 -> { object.remove(name); object.set(name + "s", value); }
                        case 2 -> object.put("note", "x");
                        default -> object.set(name, other(value, random));
                    }
                });
                gather(value, random, changes);
            });
        } else if (parent instanceof ArrayNode array) for (int index = 0; index < array.size(); index++) {
            int place = index; JsonNode value = Required.value(array.get(index));
            changes.add(() -> {
                switch (random.nextInt(4)) {
                    case 0 -> array.remove(place);
                    case 1 -> array.add(value.deepCopy());
                    default -> array.set(place, other(value, random));
                }
            });
            gather(value, random, changes);
        }
    }

    private static JsonNode other(JsonNode value, Random random) {
        if (random.nextInt(4) == 0) {
            JsonNode[] strangers = {NODES.nullNode(), NODES.booleanNode(true), NODES.arrayNode(), NODES.objectNode(), NODES.textNode(""), NODES.textNode(" "), NODES.textNode("\u2003"), NODES.textNode("7"),
                    NODES.numberNode(0), NODES.numberNode(-1), NODES.numberNode(1.5), NODES.numberNode(3_000_000_000L), NODES.arrayNode().addNull(), NODES.numberNode(BigInteger.TEN.pow(30))};
            return Required.value(strangers[random.nextInt(strangers.length)]);
        }
        if (value.isNumber()) {
            double number = value.doubleValue();
            JsonNode[] near = {NODES.numberNode(value.longValue() + 1), NODES.numberNode(value.longValue() - 1), NODES.numberNode(-value.longValue()), NODES.numberNode(value.longValue() * 100),
                    NODES.numberNode(value.longValue()), NODES.numberNode((double) value.longValue()), NODES.numberNode(Math.abs(number) * 1e-9), NODES.numberNode(number / 3), NODES.numberNode(number * 1e7)};
            return Required.value(near[random.nextInt(near.length)]);
        }
        if (value.isTextual()) return Required.value(NODES.textNode(received(nearly(Required.value(value.textValue()), random))));
        return value.isContainerNode() && !value.isEmpty() ? Required.value(value.iterator().next()) : Required.value(NODES.textNode("x"));
    }

    /** A text much like this one. An instant or a date usually moves to another. */
    private static String nearly(String text, Random random) {
        int minutes = pickOne(random, -1440, -600, -60, -1, 1, 45, 300, 1440);
        if (text.length() == 10 && text.charAt(4) == '-' && random.nextInt(3) != 0) return Required.value(LocalDate.parse(text).plusDays(minutes / 400).toString());
        if (text.length() > 19 && text.charAt(4) == '-' && random.nextInt(3) != 0) return Required.value(OffsetDateTime.parse(text.toUpperCase(Locale.ROOT)).plusMinutes(minutes).toString());
        int middle = text.length() / 2;
        return Required.value(switch (random.nextInt(16)) {
            case 0 -> text + " ";
            case 1 -> " " + text;
            case 2 -> text.repeat(1 + 130 / Math.max(1, text.length()));
            case 3 -> text.isEmpty() ? "x" : text.repeat(200).substring(0, 128);
            case 4 -> text.toUpperCase(Locale.ROOT);
            case 5 -> text.toLowerCase(Locale.ROOT);
            case 6 -> text.substring(0, middle) + text.substring(Math.min(text.length(), middle + 1));
            case 7 -> text.substring(0, middle) + "9" + text.substring(middle);
            case 8 -> "-" + text;
            case 9 -> "+" + text;
            case 10 -> "0" + text;
            case 11 -> text + "0";
            case 12 -> text + ".25";
            case 13 -> text + "e1";
            case 14 -> text.replace("T", " ");
            default -> text.replaceFirst(":\\d\\d([+-Z])", "$1");
        });
    }
    private static int pickOne(Random random, int... choices) { return choices[random.nextInt(choices.length)]; }

    /** Breaks the text itself, so that it is mostly no JSON any more. */
    private static void garble(StringBuilder body, Random random) {
        int place = random.nextInt(body.length());
        switch (random.nextInt(6)) {
            case 0 -> body.setLength(place);
            case 1 -> body.deleteCharAt(place);
            case 2 -> body.append(pick(random, "{}", " x", "]", "\u0000", " \n "));
            case 3 -> body.insert(body.indexOf("{") + 1, "\"requestId\":\"x\",");
            case 4 -> { int field = body.indexOf("\"id\":"); if (field >= 0) body.insert(field, "\"id\":1,"); }
            default -> body.insert(place, pick(random, "{", "}", "[", "]", ",", ":", "\"", "\\", "0", ".", "-", "\n", "\u0001", "é", "/**/", "NaN"));
        }
    }
}
