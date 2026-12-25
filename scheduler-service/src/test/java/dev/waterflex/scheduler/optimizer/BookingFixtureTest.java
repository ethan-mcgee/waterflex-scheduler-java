package dev.waterflex.scheduler.optimizer;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.BookingSearchPipeline;
import dev.waterflex.scheduler.BookingSnapshot;
import dev.waterflex.scheduler.BookingSnapshot.*;
import dev.waterflex.scheduler.BoundedBookingSearch;
import dev.waterflex.scheduler.BoundedBookingSearch.Candidate;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.ReservationOffers;
import dev.waterflex.scheduler.ReservationState;
import dev.waterflex.scheduler.RoadPoint;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Keeps {@code scheduler-rs/fixtures/bookings.jsonl} equal to what this scheduler's booking search finds on made-up dates
 * and to the offers it then holds side by side. The Rust engine's {@code java_booking} test must find the same windows at
 * the same cost. After an intended change, write the file again with
 * {@code ./mvnw -pl scheduler-service -am test -Dtest=BookingFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write}.
 * {@code -Dengine.fixtures.count} and {@code -Dengine.fixtures.file} write a larger set somewhere else.
 */
class BookingFixtureTest {
    private static final int COMMITTED = 150;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final ZoneId ZONE = Required.value(ZoneId.of("America/Chicago"));
    private static final LocalDate MONDAY = Required.value(LocalDate.parse("2027-01-04"));
    private static final Instant EXPIRES = Required.value(Instant.parse("2027-01-01T12:00:00Z"));
    /** The search never reads a place, only the roads. */
    private static final RoadPoint SOMEWHERE = new RoadPoint(41.25, -95.93);
    private static final String JOB = "job";
    private static final String[] SERVICES = {"install", "repair", "salt"};

    @Test void theCommittedBookingsAreJavas() throws IOException {
        Path committed = Path.of("..", "scheduler-rs", "fixtures", "bookings.jsonl");
        if (!"write".equals(System.getProperty("engine.fixtures"))) {
            assertEquals(Files.readString(committed), lines(COMMITTED), "the Rust engine's fixtures are not what Java says now");
            return;
        }
        Path file = Path.of(Required.value(System.getProperty("engine.fixtures.file", committed.toString())));
        Files.createDirectories(Required.value(file.toAbsolutePath().getParent()));
        Files.writeString(file, lines(Integer.getInteger("engine.fixtures.count", COMMITTED)));
    }

    private static String lines(int count) throws IOException {
        StringBuilder lines = new StringBuilder();
        for (int example = 0; example < count; example++) lines.append(JSON.writeValueAsString(line("booking-" + example, new Random(example * 0x9E3779B97F4A7C15L)))).append('\n');
        return Required.value(lines.toString());
    }

    private static ObjectNode line(String name, Random random) {
        var limits = random.nextBoolean() ? BoundedBookingSearch.Limits.defaults()
                : new BoundedBookingSearch.Limits(1 + random.nextInt(6), 1 + random.nextInt(2), 1 + random.nextInt(8), Required.value(List.of(1, 20, 100, 500).get(random.nextInt(4))));
        // Free miles make many arrangements cost the same. The two searches then go on from different ones after the first
        // move, and either may end up cheaper, so miles are only free where no second move follows.
        BookingSnapshot snapshot = snapshot(random, limits.depth() == 1 && random.nextInt(4) == 0);
        int hours = 1 + random.nextInt(3), most = 1 + random.nextInt(ReservationOffers.MAX_OFFERS);
        var request = new BoundedBookingSearch.Request(JOB, Required.value(SERVICES[random.nextInt(SERVICES.length)]), 15 + random.nextInt(8) * 15, hours * 60, SOMEWHERE);
        var search = new BoundedBookingSearch(snapshot, request, limits, () -> { });
        var insertion = search.search(false);
        var found = BookingSearchPipeline.combine(insertion, search.search(true), snapshot.policy());
        Map<LocalDate, Map<String, ReservationState.Hold>> holds = new TreeMap<>();
        snapshot.days().forEach((date, day) -> {
            Map<String, ReservationState.Hold> held = new TreeMap<>();
            for (Visit visit : day.visits().values()) if (visit.reservation()) held.put(visit.id(), new ReservationState.Hold(visit.jobId(), "offer-" + visit.id(), EXPIRES, false));
            holds.put(date, held);
        });
        var bundle = ReservationOffers.prepare(snapshot, request, holds, found, EXPIRES, most, () -> { });

        ObjectNode line = Required.value(JSON.createObjectNode());
        line.put("name", name).put("most", most);
        line.putObject("reach").put("technicians", limits.routes()).put("moves", limits.depth()).put("kept", limits.beam()).put("arrangements", limits.arrangementsPerWindow());
        ArrayNode dates = line.putArray("dates"), offers = line.putArray("offers");
        Map<LocalDate, Numbers> numbers = new TreeMap<>();
        for (var entry : new TreeMap<>(snapshot.days()).entrySet()) {
            LocalDate date = Required.value(entry.getKey());
            Day day = Required.value(entry.getValue());
            List<BoundedBookingSearch.Window> windows = Required.value(search.windows().stream().filter(window -> window.day().equals(date)).toList());
            // Every technician-day may lack the skill, and then there is no window to give the job's copies.
            Instant opens = windows.isEmpty() ? midnight(date) : Required.value(windows.getFirst()).start();
            DayPlan plan = withTheJob(day, snapshot.rates(), request, opens, most);
            Numbers all = new Numbers(plan);
            numbers.put(date, all);
            ObjectNode each = Required.value(dates.addObject());
            each.set("day", EngineDays.day(name + " " + date, plan, midnight(date)));
            each.put("copies", most);
            ArrayNode held = each.putArray("held"), starts = each.putArray("starts"), detours = each.putArray("detours"), slots = each.putArray("windows");
            for (PlanVisit visit : plan.getVisits()) if (Required.value(holds.get(date)).containsKey(visit.getId())) held.add(all.visit(visit.getId()));
            for (TechRoute route : plan.getRoutes()) detours.add(detour(day, Required.value(route)));
            for (var window : windows) {
                starts.add(EngineDays.seconds(window.start(), midnight(date)));
                ArrayNode places = slots.addArray();
                found.candidates().stream().filter(candidate -> candidate.window().equals(window))
                        .sorted(Comparator.comparingLong((Candidate candidate) -> candidate.costDeltaCents()).thenComparing(candidate -> candidate.fairnessDelta())
                                .thenComparing(candidate -> candidate.technicianId()).thenComparingInt(candidate -> candidate.insertionPosition()))
                        .forEach(candidate -> {
                            ObjectNode place = Required.value(places.addObject());
                            place.put("cents", candidate.costDeltaCents()).put("technician", all.technician(candidate.technicianId())).put("position", candidate.insertionPosition());
                            all.write(Required.value(place.putArray("routes")), ReservationOffers.without(candidate.arrangement(), Required.value(Set.of(JOB))), Required.value(Map.of()));
                        });
            }
        }
        for (var offer : bundle.offers()) {
            LocalDate date = offer.candidate().window().day();
            var prepared = Required.value(bundle.dates().get(date));
            offers.addObject().put("date", (int) ChronoUnit.DAYS.between(MONDAY, date)).put("start", EngineDays.seconds(offer.visit().windowStart(), midnight(date)))
                    .put("technician", Required.value(numbers.get(date)).technician(offer.candidate().technicianId())).put("cents", offer.candidate().costDeltaCents())
                    .put("arrival", EngineDays.seconds(Required.value(prepared.validation().arrivals().get(offer.holdId())), midnight(date)));
        }
        ArrayNode days = line.putArray("days");
        for (LocalDate date : numbers.keySet()) {
            var prepared = bundle.dates().get(date);
            if (prepared == null) { days.addNull(); continue; }
            // The first offer of a date takes the first copy of the job, and so on.
            Map<String, Integer> copies = new HashMap<>();
            Numbers all = Required.value(numbers.get(date));
            for (var offer : bundle.offers()) if (offer.candidate().window().day().equals(date)) copies.put(offer.holdId(), all.visit(JOB) + copies.size());
            all.write(Required.value(days.addArray()), prepared.day().baseline(), copies);
        }
        return line;
    }

    private static Instant midnight(LocalDate date) { return Required.value(date.atStartOfDay(ZONE).toInstant()); }

    /** Where technicians and visits stand in the day as the engine reads it. */
    private static final class Numbers {
        private final Map<String, Integer> technicians = new HashMap<>(), visits = new HashMap<>();
        Numbers(DayPlan plan) {
            for (TechRoute route : plan.getRoutes()) technicians.put(route.getId(), technicians.size());
            for (PlanVisit visit : plan.getVisits()) visits.put(visit.getId(), visits.size());
        }
        int technician(String id) { return Required.value(technicians.get(id)); }
        int visit(String id) { return Required.value(visits.get(id)); }
        void write(ArrayNode routes, Arrangement arrangement, Map<String, Integer> copies) {
            for (List<String> route : arrangement.routes().values()) {
                ArrayNode each = Required.value(routes.addArray());
                for (String id : Required.value(route)) { Integer copy = copies.get(id); each.add(copy == null ? visit(Required.value(id)) : copy); }
            }
        }
    }

    /** The day as it stands with the job in nobody's route, once for each offer. */
    private static DayPlan withTheJob(Day day, Rates rates, BoundedBookingSearch.Request request, Instant opens, int copies) {
        DayPlan plan = day.plan(day.baseline(), day.visits(), rates, false);
        List<PlanVisit> visits = new ArrayList<>(plan.getVisits());
        Map<String, DayPlan.RoadLeg> roads = new HashMap<>(day.roads().legs());
        List<String> names = new ArrayList<>();
        for (int copy = 0; copy < copies; copy++) names.add(copy == 0 ? JOB : JOB + "-" + copy);
        day.roads().legs().forEach((pair, leg) -> {
            String[] ends = pair.split(">");
            for (String from : ends[0].equals(JOB) ? names : List.of(ends[0])) for (String to : ends[1].equals(JOB) ? names : List.of(ends[1])) roads.put(from + ">" + to, leg);
        });
        for (String name : names)
            visits.add(new PlanVisit(Required.value(name), request.serviceId(), opens, Required.value(opens.plusSeconds(request.windowMinutes() * 60L)), request.durationMinutes(), "nobody", opens));
        return new DayPlan(plan.getRoutes(), visits, roads, Required.value(Set.of()), rates.regularHourly(), rates.overtimeHourly(), rates.mileagePerMile(),
                rates.travelBufferPct(), rates.travelBufferMinutes(), rates.arrivalBuffer());
    }

    /** The least seconds of driving the job adds between two of the route's stops, or null when no roads lead there and on. */
    private static @Nullable Long detour(Day day, TechRoute route) {
        List<String> stops = new ArrayList<>(List.of(route.getId()));
        for (PlanVisit visit : route.getVisits()) stops.add(visit.getId());
        stops.add(route.getId() + ":return");
        Long least = null;
        for (int after = 1; after < stops.size(); after++) {
            var there = day.roads().legs().get(stops.get(after - 1) + ">" + JOB);
            var on = day.roads().legs().get(JOB + ">" + stops.get(after));
            var direct = stops.size() == 2 ? new DayPlan.RoadLeg(0, 0) : day.roads().legs().get(stops.get(after - 1) + ">" + stops.get(after));
            if (there == null || on == null || direct == null) continue;
            long more = there.seconds() + on.seconds() - direct.seconds();
            if (least == null || more < least) least = more;
        }
        return least;
    }

    private static BookingSnapshot snapshot(Random random, boolean freeMiles) {
        PlanFacts.ArrivalBuffer buffer = random.nextBoolean() ? new PlanFacts.ArrivalBuffer(25, 15, 60) : PlanFacts.ArrivalBuffer.NONE;
        Rates rates = new Rates(new BigDecimal(random.nextInt(8) == 0 ? "0" : "31.25"), new BigDecimal("45.5"), new BigDecimal(freeMiles ? "0" : "0.67"),
                new BigDecimal(random.nextBoolean() ? "0" : "0.15"), random.nextInt(4), buffer);
        Map<LocalDate, Day> days = new TreeMap<>();
        for (int count = 1 + random.nextInt(3), date = 0; date < count; date++) days.put(MONDAY.plusDays(date), day(Required.value(MONDAY.plusDays(date)), rates, random));
        return new BookingSnapshot("omaha", ZONE, EXPIRES, "configuration", "roads", SchedulingPolicy.Rules.defaults(), rates, days, Required.value(Set.copyOf(days.keySet())));
    }

    /** Technicians with visits that hold, some of them slots held for other customers. A date in ten has a larger team than the search moves visits of. */
    private static Day day(LocalDate date, Rates rates, Random random) {
        Instant midnight = midnight(date);
        Map<String, Technician> technicians = new TreeMap<>();
        Map<String, int[]> places = new LinkedHashMap<>();
        places.put(JOB, somewhere(random));
        for (int count = random.nextInt(10) == 0 ? 7 + random.nextInt(3) : 1 + random.nextInt(4), index = 0; index < count; index++) {
            Technician technician = technician("tech-" + index, midnight, random);
            technicians.put(technician.id(), technician);
            places.put(technician.id(), somewhere(random));
            places.put(technician.id() + ":return", random.nextInt(3) == 0 ? somewhere(random) : Required.value(places.get(technician.id())));
        }
        int tries = random.nextInt(5 * technicians.size());
        for (int visit = 0; visit < tries; visit++) places.put("visit-" + visit, somewhere(random));
        Roads roads = roads(places, random);
        Map<String, Visit> visits = new TreeMap<>();
        Map<String, List<String>> routes = new TreeMap<>();
        for (String id : technicians.keySet()) routes.put(id, new ArrayList<>());
        List<Technician> crew = Required.value(List.copyOf(technicians.values()));
        for (int index = 0; index < tries; index++) {
            Technician technician = Required.value(crew.get(random.nextInt(crew.size())));
            List<String> services = Required.value(technician.services().stream().sorted().toList());
            Instant opens = Required.value(midnight.plusSeconds((420 + random.nextInt(33) * 15) * 60L));
            boolean held = random.nextInt(5) == 0;
            var visit = new Visit("visit-" + index, held ? "job-of-" + index : "visit-" + index, Required.value(services.get(random.nextInt(services.size()))), opens,
                    Required.value(opens.plusSeconds((60 + random.nextInt(4) * 60) * 60L)), 15 + random.nextInt(7) * 15, SOMEWHERE, technician.id(), opens, held);
            List<String> route = Required.value(routes.get(technician.id()));
            int position = random.nextInt(route.size() + 1);
            route.add(position, visit.id());
            visits.put(visit.id(), visit);
            Day day = new Day(technicians, visits, new Arrangement(routes), 0, roads);
            if (day.evaluate(day.baseline(), visits, rates).feasible() && RouteEvaluator.evaluate(day.plan(day.baseline(), visits, rates, true)).feasible()) continue;
            route.remove(position);
            visits.remove(visit.id());
        }
        Day day = new Day(technicians, visits, new Arrangement(routes), 0, roads);
        // The host plans each appointment for when the technician gets there.
        var arrivals = day.evaluate(day.baseline(), visits, rates).arrivals();
        visits.replaceAll((id, visit) -> new Visit(Required.value(id), visit.jobId(), visit.serviceId(), visit.windowStart(), visit.windowEnd(), visit.durationMinutes(), visit.location(),
                visit.originalTechnicianId(), Required.value(arrivals.get(id)), visit.reservation()));
        return new Day(technicians, visits, day.baseline(), 0, roads);
    }

    private static Technician technician(String id, Instant midnight, Random random) {
        int start = 420 + random.nextInt(5) * 30, end = start + 480 + random.nextInt(3) * 30;
        List<TechRoute.Unavailable> off = new ArrayList<>();
        TechRoute.Lunch lunch = null;
        if (random.nextInt(4) == 0) {
            int from = start - 30 + random.nextInt(16) * 30;
            off.add(new TechRoute.Unavailable(at(midnight, from), at(midnight, from + 30 + random.nextInt(5) * 30)));
        } else if (random.nextInt(3) != 0) {
            int from = 630 + random.nextInt(3) * 15, minutes = 30 + random.nextInt(2) * 30;
            lunch = new TechRoute.Lunch(at(midnight, from), at(midnight, from + minutes + random.nextInt(7) * 15), minutes,
                    random.nextBoolean() ? TechRoute.LunchOrder.LUNCH_THEN_DRIVE : TechRoute.LunchOrder.DRIVE_THEN_LUNCH);
        }
        Set<String> services = new TreeSet<>(List.of(Required.value(SERVICES[random.nextInt(SERVICES.length)])));
        for (String service : SERVICES) if (random.nextInt(4) != 0) services.add(service);
        return new Technician(id, at(midnight, start), at(midnight, end), random.nextInt(4) == 0 ? 240 + random.nextInt(240) : 540, 0, services, off, SOMEWHERE, SOMEWHERE, 1, lunch);
    }

    private static Instant at(Instant midnight, int minute) { return Required.value(midnight.plusSeconds(minute * 60L)); }
    private static int[] somewhere(Random random) { return new int[]{random.nextInt(30), random.nextInt(30)}; }

    /** Roads that take about as long as the way is, one in two hundred missing. The job is next to itself. */
    private static Roads roads(Map<String, int[]> places, Random random) {
        Map<String, DayPlan.RoadLeg> legs = new HashMap<>();
        Set<String> missing = new HashSet<>();
        places.forEach((from, here) -> places.forEach((to, there) -> {
            int way = Math.abs(here[0] - there[0]) + Math.abs(here[1] - there[1]);
            if (from.equals(JOB) && to.equals(JOB)) legs.put(JOB + ">" + JOB, new DayPlan.RoadLeg(0, 0));
            else if (random.nextInt(200) == 0) missing.add(from + ">" + to);
            else legs.put(from + ">" + to, new DayPlan.RoadLeg(120 + way * 40L + random.nextInt(120), 300 + way * 700L + random.nextInt(900)));
        }));
        return new Roads(legs, missing);
    }
}
