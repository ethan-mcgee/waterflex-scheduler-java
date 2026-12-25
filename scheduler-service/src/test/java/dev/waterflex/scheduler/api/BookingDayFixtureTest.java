package dev.waterflex.scheduler.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.BookingSnapshot;
import dev.waterflex.scheduler.CalculationJson;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.RoadPoint;
import dev.waterflex.scheduler.api.BookingDayState.HoldState;
import dev.waterflex.scheduler.api.BookingDayState.TechnicianState;
import dev.waterflex.scheduler.api.BookingDayState.Unwritten;
import dev.waterflex.scheduler.api.BookingReconciliation.Ending;
import dev.waterflex.scheduler.api.PublicRequests.BookingOffersRequest;
import dev.waterflex.scheduler.api.PublicResponses.*;
import dev.waterflex.scheduler.api.PublicTypes.CoordinateSource;
import dev.waterflex.scheduler.api.PublicTypes.TechnicianDayVersion;
import java.io.IOException;
import java.time.*;
import java.util.*;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import static dev.waterflex.scheduler.api.MadeUpRequests.*;

/**
 * Keeps {@code scheduler-rs/fixtures/booking-days.jsonl} equal to what this scheduler makes of made-up requests for offers:
 * what they say, and how it goes on with what was stored of each of their dates before. Both schedulers work on the same
 * rows, so the Rust service's {@code java_booking_days} test must understand them and go on with them in the same way. After
 * an intended change, write the file again with
 * {@code ./mvnw -pl scheduler-service -am test -Dtest=BookingDayFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write}.
 * {@code -Dengine.fixtures.count} and {@code -Dengine.fixtures.file} write a larger set somewhere else.
 */
class BookingDayFixtureTest {
    private static final int COMMITTED = 100;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int[] SECONDS = {-600, -1, 0, 1, 60, 300, 600, 600};

    /** What a request says. */
    record Facts(String digest, String place, List<SkippedTechnicianDay> skipped, List<Day> days) { }

    /** What becomes of a date: as it is, and when its held slots do not fit any more. Nothing when the stored state cannot be read. */
    record Day(LocalDate date, @Nullable List<TechnicianDayVersion> outdated, @Nullable Next next, @Nullable Next withoutHolds) { }

    /** What the scheduler goes on with, and the facts of every visit in its routes. */
    record Next(BookingDayState state, Map<String, Ending> ended, Map<String, List<String>> routes) { }

    @Test void bothSchedulersGoOnWithTheSameDays() throws IOException { check("booking-days.jsonl", COMMITTED, this::lines); }

    private String lines(int count) throws IOException {
        StringBuilder lines = new StringBuilder();
        for (int example = 0; example < count; example++) {
            // Seeds next to each other would all begin with the same number.
            Random random = new Random(example * 0x9E3779B97F4A7C15L);
            Instant now = Required.value(CLOCK.instant().plusNanos(random.nextInt(3) * 500_000_000L));
            String body = body(askForOffers(random), random.nextInt(5) == 0, random);
            ObjectNode line = Required.value(JSON.createObjectNode().put("name", "booking-" + example).put("body", body).put("now", now.toString()));
            ObjectNode stored = Required.value(line.putObject("stored"));
            int status = 200; String answer;
            try { answer = CalculationJson.write(facts(Required.value(PublicRequests.read(body, BookingOffersRequest.class)), now, stored, random)); }
            catch (RequestBooking.JobUnlocatable | RequestBooking.Contradictory refused) {
                status = 422; answer = CalculationJson.write(new Problem(ErrorCode.INCOMPLETE_FACTS, Required.value(refused.getMessage())));
            }
            catch (IllegalArgumentException | ArithmeticException invalid) {
                status = 400; answer = CalculationJson.write(new Problem(ErrorCode.INVALID_REQUEST, "Refused"));
            }
            line.put("status", status).put("answer", answer).put("offers", CalculationJson.write(offers(random)));
            lines.append(JSON.writeValueAsString(line)).append('\n');
        }
        return Required.value(lines.toString());
    }

    private static ObjectNode askForOffers(Random random) {
        ObjectNode request = request(random, false), snapshot = (ObjectNode) Required.value(request.get("snapshot"));
        LocalDate first = LocalDate.parse(Required.value(request.remove("serviceDate")).asText());
        int later = random.nextInt(10) == 0 ? 20 : random.nextInt(3);
        if (later > 0) repeatLater(snapshot, 1 + random.nextInt(later));
        if (random.nextInt(6) == 0) disorder(snapshot, random);
        ObjectNode job = Required.value(request.putObject("job").put("id", "job").put("serviceId", pick(random, SERVICES)).put("durationMinutes", 15 + random.nextInt(6) * 15));
        place(Required.value(job.putObject("location")), random);
        int before = random.nextInt(5) == 0 && later < 20 ? 1 : 0;
        request.putObject("horizon").put("firstDate", first.minusDays(before).toString()).put("lastDate", first.plusDays(later).toString());
        return Required.value(request.put("offerLimit", 1 + random.nextInt(4)).put("windowHours", 1 + random.nextInt(8)));
    }

    /** Lets two of a technician's appointments start at the same time, or in another order than the technician comes by. */
    private static void disorder(ObjectNode snapshot, Random random) {
        Map<String, List<ObjectNode>> days = new TreeMap<>();
        for (JsonNode visit : Required.value(snapshot.get("appointments")))
            days.computeIfAbsent(visit.path("technicianId").asText() + visit.path("serviceDate").asText(), _ -> new ArrayList<>()).add((ObjectNode) Required.value(visit));
        for (List<ObjectNode> day : days.values()) {
            if (Required.value(day).size() < 2) continue;
            day.sort(Comparator.comparingInt(visit -> Required.value(visit).path("sequence").asInt()));
            ObjectNode one = Required.value(day.get(0)), next = Required.value(day.get(1));
            JsonNode start = Required.value(one.get("plannedStart")), id = Required.value(one.get("id"));
            if (random.nextInt(3) == 0) one.set("plannedStart", next.get("plannedStart"));
            if (random.nextBoolean()) { one.set("id", next.get("id")); next.set("id", id); }
            next.set("plannedStart", start);
        }
    }

    private static Facts facts(BookingOffersRequest request, Instant now, ObjectNode stored, Random random) throws IOException {
        var built = RequestBooking.build(request, "made-up", now, MadeUpRequests::locate);
        List<Day> days = new ArrayList<>();
        for (var entry : new TreeMap<>(built.snapshot().days()).entrySet()) {
            LocalDate date = Required.value(entry.getKey()); BookingSnapshot.Day host = Required.value(entry.getValue());
            String text = random.nextInt(4) == 0 ? null : body((ObjectNode) Required.value(JSON.readTree(CalculationJson.write(state(host, request.job().id(), now, random)))), random.nextInt(12) == 0, random);
            if (text != null) stored.put(date.toString(), text);
            BookingDayState before;
            try { before = text == null ? null : PublicRequests.read(text, BookingDayState.class); }
            catch (IllegalArgumentException | NullPointerException unreadable) { days.add(new Day(date, null, null, null)); continue; }
            var outdated = BookingReconciliation.stale(before, host, now).stream()
                    .map(day -> new TechnicianDayVersion(day.technicianId(), date, RequestBooking.instant(day.recorded()))).toList();
            var next = BookingReconciliation.reconcile(before, host, request.job().id(), now);
            days.add(new Day(date, Required.value(outdated), next(next), next(BookingReconciliation.infeasible(next, host))));
        }
        return new Facts(DailyProposals.sha256(CalculationJson.write(request)), point(built.request().location()), built.skipped(), days);
    }

    private static Next next(BookingReconciliation.Result result) {
        Map<String, List<String>> routes = new TreeMap<>();
        result.day().baseline().routes().forEach((technician, route) -> routes.put(technician, Required.value(route.stream().map(id -> {
            BookingSnapshot.Visit visit = Required.value(result.day().visits().get(id));
            return visit.id() + " " + visit.serviceId() + " " + visit.durationMinutes() + " " + visit.windowStart() + " " + visit.windowEnd() + " " + point(visit.location());
        }).toList())));
        return new Next(result.state(), result.ended(), routes);
    }

    private static String point(RoadPoint point) { return Required.value(String.format(Locale.ROOT, "%.5f,%.5f", point.lat(), point.lng())); }

    /** What could be stored of a date from some time ago: the host has changed some of it since, and does not know of all of it. */
    private static BookingDayState state(BookingSnapshot.Day host, String job, Instant now, Random random) {
        Map<String, List<String>> expected = new TreeMap<>(), routes = new TreeMap<>();
        host.baseline().routes().forEach((technician, route) -> expected.put(technician, new ArrayList<>(route)));
        if (random.nextInt(3) == 0) {
            if (random.nextInt(3) == 0 && !expected.isEmpty()) expected.remove(any(expected, random));
            if (random.nextInt(3) == 0) expected.put("gone", new ArrayList<>(random.nextBoolean() ? Required.value(List.<String>of()) : Required.value(List.of("appt-gone"))));
            if (random.nextBoolean()) move(expected, random);
            if (random.nextInt(3) == 0 && !expected.isEmpty()) Required.value(expected.get(any(expected, random))).add("appt-cancelled");
        }
        expected.forEach((technician, route) -> routes.put(technician, new ArrayList<>(route)));
        for (int moves = Math.max(0, random.nextInt(5) - 2); moves > 0; moves--) move(routes, random);
        Map<String, HoldState> holds = new TreeMap<>();
        for (int left = routes.isEmpty() ? 0 : random.nextInt(40) == 0 ? 80 : Math.max(0, random.nextInt(6) - 2); left > 0; left--) {
            String technician = any(routes, random), id = uuid(random);
            List<String> route = Required.value(routes.get(technician));
            route.add(random.nextInt(route.size() + 1), id);
            Instant opens = Required.value(now.plusSeconds(86_400 + random.nextInt(40) * 900L));
            holds.put(id, new HoldState(random.nextInt(4) == 0 ? job : "job-" + left, uuid(random), "set-" + uuid(random), later(now, random),
                    pick(random, SERVICES), opens, Required.value(opens.plusSeconds(3600L * (1 + random.nextInt(8)))), 15 + random.nextInt(6) * 15,
                    (4_100_000_000L + random.nextInt(50_000_000)) / 1e8, -(9_600_000 + random.nextInt(50_000)) / 1e5, Required.value(opens.plusSeconds(random.nextInt(3600))), technician,
                    random.nextInt(4) == 0 ? null : pick(random, "HOST", "NOMINATIM").equals("HOST") ? CoordinateSource.HOST : CoordinateSource.NOMINATIM));
        }
        Map<String, TechnicianState> technicians = new TreeMap<>();
        routes.forEach((id, route) -> {
            BookingSnapshot.Technician technician = host.technicians().get(id);
            long current = technician == null ? RequestBooking.version(now) : technician.scheduleVersion(), version = random.nextInt(3) == 0 ? current - 1_000_000_007 : current;
            List<Long> superseded = new ArrayList<>();
            for (int left = random.nextInt(12) == 0 ? 31 : Math.max(0, random.nextInt(4) - 1); left > 0; left--) superseded.add(version - left * 1_000_000_000L);
            if (version != current && random.nextInt(6) == 0) superseded.add(random.nextInt(superseded.size() + 1), current);
            List<String> before = random.nextInt(3) == 0 ? Required.value(List.of("appt-before")) : Required.value(host.baseline().routes().getOrDefault(id, List.of()));
            technicians.put(id, new TechnicianState(version, Required.value(expected.get(id)), Required.value(route), random.nextInt(8) == 0 ? null : superseded,
                    random.nextInt(4) == 0 ? new Unwritten(before, later(now, random)) : null));
        });
        return new BookingDayState(technicians, holds);
    }

    private static String any(Map<String, List<String>> routes, Random random) { return Required.value(List.copyOf(routes.keySet()).get(random.nextInt(routes.size()))); }

    private static String uuid(Random random) { return Required.value(new UUID(random.nextLong(), random.nextLong()).toString()); }

    private static Instant later(Instant now, Random random) { return Required.value(now.plusSeconds(SECONDS[random.nextInt(SECONDS.length)])); }

    /** Takes a visit from one route and puts it somewhere into any route. */
    private static void move(Map<String, List<String>> routes, Random random) {
        if (routes.isEmpty()) return;
        List<String> from = Required.value(routes.get(any(routes, random))), to = Required.value(routes.get(any(routes, random)));
        if (from.isEmpty()) return;
        String visit = Required.value(from.remove(random.nextInt(from.size())));
        to.add(random.nextInt(to.size() + 1), visit);
    }

    /** An answer that could be stored, by this scheduler or by an earlier version of it. */
    private static OfferSet offers(Random random) {
        LocalDate date = Required.value(LocalDate.parse("2026-10-12").plusDays(random.nextInt(40)));
        Instant opens = Required.value(date.atTime(8 + random.nextInt(8), 0).toInstant(ZoneOffset.UTC));
        List<Offer> offers = new ArrayList<>();
        for (int left = random.nextInt(5); left > 0; left--)
            offers.add(new Offer(uuid(random), date, new PublicTypes.Window(opens, Required.value(opens.plusSeconds(3600L * left)))));
        List<SkippedTechnicianDay> skipped = random.nextInt(3) == 0 ? Required.value(List.of(new SkippedTechnicianDay("Zoë", date, Required.value(SkipReason.values()[random.nextInt(SkipReason.values().length)]), "Nobody knows \"where\""))) : Required.value(List.<SkippedTechnicianDay>of());
        int version = random.nextInt(5);
        Refinement refinement = version < 1 ? null : Refinement.values()[random.nextInt(Refinement.values().length)];
        boolean complete = random.nextBoolean();
        List<LocalDate> incomplete = version < 2 ? null : complete || random.nextInt(4) == 0 ? Required.value(List.<LocalDate>of()) : Required.value(List.of(date, Required.value(date.plusDays(1 + random.nextInt(3)))));
        RefinementStop stop = version < 3 || refinement != Refinement.SHORTENED ? null : random.nextBoolean() ? RefinementStop.CAP : RefinementStop.DEADLINE;
        return new OfferSet("set-" + uuid(random), Required.value(CLOCK.instant().plusMillis(random.nextInt(3) * 250L)), offers, complete, skipped, refinement, incomplete, stop,
                version < 3 || random.nextInt(4) == 0 ? null : random.nextInt(60), version < 4 ? null : new StageTimings(random.nextInt(900) * 1L, random.nextBoolean() ? null : random.nextInt(3000) * 1L));
    }
}
