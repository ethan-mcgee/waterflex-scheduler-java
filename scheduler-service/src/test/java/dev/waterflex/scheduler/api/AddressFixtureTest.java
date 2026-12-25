package dev.waterflex.scheduler.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import dev.waterflex.scheduler.Required;
import dev.waterflex.scheduler.RoadPoint;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Keeps {@code scheduler-rs/fixtures/addresses.jsonl} equal to what this scheduler makes of the same made-up addresses and
 * Nominatim answers. The Rust service's {@code java_addresses} test must read every street line, ask Nominatim and choose
 * the house the same way. The first line has every ending of a street name in its standard form. After an intended
 * change, write the file again with
 * {@code ./mvnw -pl scheduler-service -am test -Dtest=AddressFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write}.
 * {@code -Dengine.fixtures.count} and {@code -Dengine.fixtures.file} write a larger set somewhere else.
 */
class AddressFixtureTest {
    private static final int COMMITTED = 200;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String[] HOUSES = {"2125", "2125", "7", "12B", "12b", "123-125", "123 1/2", "1231/2", "123\u00bd", "8 \u00bd", "9-11C 1/2", "12BC", "12-", "1/2", "#5", ""};
    private static final String[] DIRECTIONS = {"", "", "", "N", "n.", "North", "S", "South", "E.", "East", "West", "NE", "Northwest", "S.E.", "southwest"};
    private static final String[] NAMES = {"Crest Ridge", "Maple", "Saint Marys", "St. Marys", "St", "Sainte Genevieve", "O'Neil", "Front", "Key West", "Park",
        "72nd", "Seventy-Second", "seventy second", "First", "1st", "Twenty First", "21st", "Fortieth", "Eleventh", "Ninety-Ninth", "One Hundredth", "Twenty Tenth",
        "US-6", "US 6", "U.S. Highway 6", "US Rte 30", "Us Hwy", "Highway 370", "Hwy 370", "Hiway 7A", "I-80", "Interstate 80", "County Road 12", "Co Rd 12a", "CR 12",
        "County", "N-6", "Route 6", "Avenue B", "B", "North", "The Strand", "\u00d1and\u00fa", "Lower Lake", "Oak Trailer"};
    private static final String[] UNITS = {"", "", "", "", ", Apt 4", " Apt. 4B", " #4", " # 4", " Unit B-2", " STE 200", ", Suite 200-A-1", " Lobby", " rear", " Ph.", " Key 3", " Floor", ",", " Bldg \u00bd"};
    private static final String[] STATES = {"NE", "NE", "ne", "Ne", "IA", "NC", "DC", "PR"};
    private static final String[] STATE_NAMES = {"Nebraska", "Nebraska", "NE", "Iowa", "North Carolina", "north-carolina", "District of Columbia", "Puerto Rico"};
    private static final String[] LATITUDES = {"41.1637462", "41.163745", " 41.2 ", "+41.23", "4.1e1", "-41.999995", ".5"};
    private static final String[] LONGITUDES = {"-96.0079032", "-96.007905", "-9.6e1", "-0.000006", "179.999999"};
    private static final String[] NOT_DEGREES = {"", "north", "91", "NaN", "1e400", "0x10", "41,2"};

    /** What the stub answers to the first, second and third search of an address, and the searches it was sent. */
    private String[] answers = {"[]", "[]", "[]"};
    private final List<ObjectNode> asked = Required.value(Collections.synchronizedList(new ArrayList<>()));
    private final HttpServer nominatim;

    AddressFixtureTest() throws IOException {
        nominatim = Required.value(HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0));
        nominatim.createContext("/search", exchange -> {
            Map<String, String> query = new TreeMap<>();
            for (String pair : Required.value(exchange.getRequestURI().getRawQuery()).split("&")) {
                String[] parts = pair.split("=", 2);
                query.put(URLDecoder.decode(Required.value(parts[0]), StandardCharsets.UTF_8), URLDecoder.decode(Required.value(parts[1]), StandardCharsets.UTF_8));
            }
            ObjectNode search = Required.value(JSON.createObjectNode());
            query.forEach(search::put);
            byte[] answer = answers[Math.min(asked.size(), answers.length - 1)].getBytes(StandardCharsets.UTF_8);
            asked.add(search);
            exchange.sendResponseHeaders(200, answer.length);
            exchange.getResponseBody().write(answer);
            exchange.close();
        });
        nominatim.start();
    }

    @AfterEach void stop() { nominatim.stop(0); }

    @Test void theCommittedPlacesAreJavas() throws IOException {
        Path committed = Path.of("..", "scheduler-rs", "fixtures", "addresses.jsonl");
        if (!"write".equals(System.getProperty("engine.fixtures"))) {
            assertEquals(Files.readString(committed), lines(COMMITTED), "the Rust service's fixtures are not what Java finds now");
            return;
        }
        Path file = Path.of(Required.value(System.getProperty("engine.fixtures.file", committed.toString())));
        Files.createDirectories(Required.value(file.toAbsolutePath().getParent()));
        Files.writeString(file, lines(Integer.getInteger("engine.fixtures.count", COMMITTED)));
    }

    private String lines(int count) throws IOException {
        NominatimGeocoder geocoder = new NominatimGeocoder("http://127.0.0.1:" + nominatim.getAddress().getPort());
        // Sorted, because the variants come in another order in every run.
        Map<String, String> endings = new TreeMap<>();
        for (List<String> pair : StreetAddress.SUFFIX_PAIRS) for (String spelling : Required.value(pair)) endings.put(spelling, StreetAddress.normalizeStreet("Main " + spelling));
        StreetAddress.SUFFIX_VARIANTS.forEach((_, spellings) -> {
            for (String spelling : Required.value(spellings)) endings.put(spelling, StreetAddress.normalizeStreet("Main " + spelling));
        });
        StringBuilder lines = new StringBuilder(JSON.writeValueAsString(endings)).append('\n');
        for (int example = 0; example < count; example++) {
            // Seeds next to each other would all begin with the same number.
            Random random = new Random(example * 0x9E3779B97F4A7C15L);
            String street = street(random);
            PublicTypes.Address address = new PublicTypes.Address(spaced(pick(random, HOUSES) + " " + street + pick(random, UNITS), random), null,
                    pick(random, "Omaha", "La Vista", "O'Fallon & Co"), pick(random, STATES), pick(random, "68130", "68130-1234", " 68130", " 6813"));
            StreetAddress.StreetLine line = StreetAddress.parseStreetLine(address.line1());
            for (int stage = 0; stage < answers.length; stage++) answers[stage] = results(address, line, street, random);
            asked.clear();
            ObjectNode written = Required.value(JSON.createObjectNode());
            written.put("name", "address-" + example).put("line1", address.line1()).put("city", address.city()).put("state", address.state())
                    .put("postalCode", address.postalCode()).put("house", line.houseNumber()).put("street", line.street()).put("normal", StreetAddress.normalizeStreet(line.street()));
            ArrayNode answered = written.putArray("answers");
            for (String answer : answers) answered.add(answer);
            try {
                RoadPoint point = geocoder.locate(address);
                written.put("point", point == null ? null : String.format(Locale.ROOT, "%.5f,%.5f", point.lat(), point.lng()));
            } catch (NominatimGeocoder.Unavailable unavailable) { written.put("refused", unavailable.getMessage()); }
            written.putArray("asked").addAll(asked);
            lines.append(JSON.writeValueAsString(written)).append('\n');
        }
        return Required.value(lines.toString());
    }

    private static String pick(Random random, String... choices) { return Required.value(choices[random.nextInt(choices.length)]); }

    private static String ending(Random random) {
        if (random.nextInt(6) == 0) return "";
        List<String> pair = Required.value(StreetAddress.SUFFIX_PAIRS.get(random.nextInt(StreetAddress.SUFFIX_PAIRS.size())));
        List<String> spellings = new ArrayList<>(pair);
        List<String> variants = StreetAddress.SUFFIX_VARIANTS.get(pair.get(1));
        if (variants != null) spellings.addAll(variants);
        return Required.value(spellings.get(random.nextInt(spellings.size())));
    }

    private static String street(Random random) {
        return Required.value((pick(random, DIRECTIONS) + " " + pick(random, NAMES) + " " + ending(random) + (random.nextInt(8) == 0 ? "." : "") + " "
                + (random.nextInt(4) == 0 ? pick(random, DIRECTIONS) : "")).trim());
    }

    /** The text in other capitals, perhaps, and with other spaces between its words. */
    private static String spaced(String text, Random random) {
        String cased = random.nextInt(4) == 0 ? text.toUpperCase(Locale.ROOT) : random.nextInt(4) == 0 ? text.toLowerCase(Locale.ROOT) : text;
        StringBuilder spaced = new StringBuilder();
        for (char each : cased.toCharArray()) spaced.append(each == ' ' && random.nextInt(12) == 0 ? pick(random, "  ", "\t", " \n ") : String.valueOf(each));
        return Required.value(spaced.toString());
    }

    /** Up to three results, most of which are nearly the house. */
    private static String results(PublicTypes.Address address, StreetAddress.StreetLine line, String street, Random random) throws IOException {
        ArrayNode results = Required.value(JSON.createArrayNode());
        String lat = pick(random, LATITUDES), lng = pick(random, LONGITUDES);
        for (int left = random.nextInt(4); left > 0; left--) {
            ObjectNode result = results.addObject();
            boolean elsewhere = random.nextInt(8) == 0;
            result.put("lat", elsewhere ? pick(random, LATITUDES) : lat).put("lon", elsewhere ? pick(random, LONGITUDES) : lng).put("place_id", random.nextInt(1000));
            if (random.nextInt(60) == 0) result.put(pick(random, "lat", "lon"), pick(random, NOT_DEGREES));
            if (random.nextInt(120) == 0) result.remove(pick(random, "lat", "lon"));
            if (random.nextInt(120) == 0) result.put("lat", 41.2);
            ObjectNode found = result.putObject("address");
            String house = Required.value(Objects.requireNonNullElse(line.houseNumber(), "1"));
            if (random.nextInt(12) != 0) found.put("house_number", switch (random.nextInt(8)) {
                case 0 -> house + "0";
                case 1 -> " " + house.toUpperCase(Locale.ROOT).replace("1/2", " \u00bd");
                default -> house;
            });
            if (random.nextInt(20) != 0) found.put("road", switch (random.nextInt(8)) {
                case 0 -> street(random);
                case 1 -> "South " + street;
                case 2, 3 -> StreetAddress.normalizeStreet(line.street());
                default -> line.street();
            });
            if (random.nextInt(8) != 0) found.put("city", pick(random, address.city(), "Millard"));
            if (random.nextInt(4) != 0) found.put("state", random.nextInt(3) == 0 ? pick(random, STATE_NAMES) : address.state());
            if (random.nextInt(20) != 0) found.put("postcode", random.nextInt(10) == 0 ? "68103" : pick(random, address.postalCode(), "68130", "68130-9999"));
            if (random.nextInt(20) != 0) found.put("country_code", pick(random, "us", "us", "us", "us", "us", "us", "US", "ca"));
            if (random.nextInt(120) == 0) found.put("house_number", 2125);
        }
        return Required.value(random.nextInt(100) == 0 ? "{\"error\":\"busy\"}" : JSON.writeValueAsString(results));
    }
}
