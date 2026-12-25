package dev.waterflex.scheduler.api;

import dev.waterflex.scheduler.CalculationJson;
import dev.waterflex.scheduler.Required;
import java.nio.file.Files;
import java.nio.file.Path;
import java.lang.reflect.RecordComponent;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;
import static org.junit.jupiter.api.Assertions.*;

/** Keeps the Java public types and docs/api/openapi-v1.yaml in agreement. */
class PublicApiContractTest {
    private static final Map<String, Object> SPEC = load();
    private static final Map<String, Object> SCHEMAS = map(map(SPEC.get("components")).get("schemas"));
    private static final Map<String, Object> EXAMPLES = map(map(SPEC.get("components")).get("examples"));

    /** Every object schema in the spec, with the Java record that implements it. */
    private static final Map<String, Class<? extends Record>> TYPES = types();

    private static Map<String, Class<? extends Record>> types() {
        Map<String, Class<? extends Record>> types = new LinkedHashMap<>();
        types.put("Address", PublicTypes.Address.class);
        types.put("Location", PublicTypes.Location.class);
        types.put("Window", PublicTypes.Window.class);
        types.put("Rates", PublicTypes.Rates.class);
        types.put("ArrivalBuffer", PublicTypes.ArrivalBuffer.class);
        types.put("LunchBreak", PublicTypes.LunchBreak.class);
        types.put("Policy", PublicTypes.Policy.class);
        types.put("Technician", PublicTypes.Technician.class);
        types.put("TechnicianDay", PublicTypes.TechnicianDay.class);
        types.put("Appointment", PublicTypes.Appointment.class);
        types.put("Snapshot", PublicTypes.Snapshot.class);
        types.put("TechnicianDayVersion", PublicTypes.TechnicianDayVersion.class);
        types.put("DailyProposalRequest", PublicRequests.DailyProposalRequest.class);
        types.put("RepairProposalRequest", PublicRequests.RepairProposalRequest.class);
        types.put("RouteEvaluationRequest", PublicRequests.RouteEvaluationRequest.class);
        types.put("RouteEvaluation", PublicResponses.RouteEvaluation.class);
        types.put("RouteInsertionRequest", PublicRequests.RouteInsertionRequest.class);
        types.put("InsertionJob", PublicRequests.InsertionJob.class);
        types.put("RouteInsertionResult", PublicResponses.RouteInsertionResult.class);
        types.put("InsertionTechnicianDay", PublicResponses.InsertionTechnicianDay.class);
        types.put("InsertionGap", PublicResponses.InsertionGap.class);
        types.put("InsertionLeg", PublicResponses.InsertionLeg.class);
        types.put("InsertionStart", PublicResponses.InsertionStart.class);
        types.put("RouteTotals", PublicResponses.RouteTotals.class);
        types.put("RouteGeometry", PublicResponses.RouteGeometry.class);
        types.put("GeometryRoute", PublicResponses.GeometryRoute.class);
        types.put("GeometryLeg", PublicResponses.GeometryLeg.class);
        types.put("LocatedStop", PublicResponses.LocatedStop.class);
        types.put("BookingOffersRequest", PublicRequests.BookingOffersRequest.class);
        types.put("RequestOnly", PublicRequests.RequestOnly.class);
        types.put("ConfirmRequest", PublicRequests.ConfirmRequest.class);
        types.put("CommitRequest", PublicRequests.CommitRequest.class);
        types.put("WhoAmI", PublicResponses.WhoAmI.class);
        types.put("PlannedStop", PublicResponses.PlannedStop.class);
        types.put("PlannedRoute", PublicResponses.PlannedRoute.class);
        types.put("PlannedLunch", PublicResponses.PlannedLunch.class);
        types.put("DailyProposal", PublicResponses.DailyProposal.class);
        types.put("SkippedTechnicianDay", PublicResponses.SkippedTechnicianDay.class);
        types.put("UnheldTechnicianDay", PublicResponses.UnheldTechnicianDay.class);
        types.put("Offer", PublicResponses.Offer.class);
        types.put("OfferSet", PublicResponses.OfferSet.class);
        types.put("Hold", PublicResponses.Hold.class);
        types.put("Released", PublicResponses.Released.class);
        types.put("Assignment", PublicResponses.Assignment.class);
        types.put("CommitReceipt", PublicResponses.CommitReceipt.class);
        types.put("Problem", PublicResponses.Problem.class);
        types.put("StaleProblem", PublicResponses.StaleProblem.class);
        types.put("RequestStatus", PublicResponses.RequestStatus.class);
        types.put("RequestResult", PublicResponses.RequestResult.class);
        return types;
    }

    private static Map<String, Object> load() {
        try {
            Object parsed = new Yaml(new SafeConstructor(new LoaderOptions())).load(Files.readString(Path.of("../docs/api/openapi-v1.yaml")));
            return map(parsed);
        } catch (java.io.IOException failure) { throw new IllegalStateException("Cannot read the OpenAPI spec", failure); }
    }

    private static Map<String, Object> map(@Nullable Object value) {
        assertInstanceOf(Map.class, value);
        Map<String, Object> copy = new LinkedHashMap<>();
        ((Map<?, ?>) Required.value(value)).forEach((key, item) -> copy.put(String.valueOf(key), Required.value(item)));
        return copy;
    }

    private static void assertMatches(String where, Map<String, Object> schema, Class<? extends Record> type) {
        Set<String> properties = new TreeSet<>(map(schema.get("properties")).keySet());
        Set<String> required = new TreeSet<>();
        Object listed = schema.get("required");
        if (listed instanceof List<?> names) for (Object name : names) required.add(String.valueOf(name));
        Set<String> components = new TreeSet<>(), nonNull = new TreeSet<>();
        for (RecordComponent component : type.getRecordComponents()) {
            components.add(component.getName());
            if (!component.getAnnotatedType().isAnnotationPresent(Nullable.class)) nonNull.add(component.getName());
        }
        assertEquals(properties, components, where + " fields");
        assertEquals(required, nonNull, where + " required fields");
        assertEquals(Boolean.FALSE, schema.get("additionalProperties"), where + " must reject unknown fields");
    }

    @Test void everyObjectSchemaHasAJavaRecordWithTheSameFieldsAndRequiredness() {
        Set<String> objectSchemas = new HashSet<>();
        SCHEMAS.forEach((name, schema) -> { if ("object".equals(map(schema).get("type"))) objectSchemas.add(name); });
        assertEquals(objectSchemas, TYPES.keySet(), "object schemas without a Java record, or records without a schema");
        TYPES.forEach((name, type) -> assertMatches(Required.value(name), map(SCHEMAS.get(name)), Required.value(type)));
        assertMatches("RepairProposalRequest.absence", map(map(map(SCHEMAS.get("RepairProposalRequest")).get("properties")).get("absence")), PublicRequests.Absence.class);
        assertMatches("BookingOffersRequest.job", map(map(map(SCHEMAS.get("BookingOffersRequest")).get("properties")).get("job")), PublicRequests.Job.class);
        assertMatches("BookingOffersRequest.horizon", map(map(map(SCHEMAS.get("BookingOffersRequest")).get("properties")).get("horizon")), PublicRequests.Horizon.class);
    }

    /** The error codes and skip reasons the scheduler knows are exactly the ones the spec lists, so a host can switch on every one. */
    @Test void everyErrorCodeAndSkipReasonIsInTheSpecAndNoOther() {
        assertEquals(listed("Problem", "error"), names(PublicResponses.ErrorCode.values()));
        assertEquals(listed("SkippedTechnicianDay", "reason"), names(PublicResponses.SkipReason.values()));
    }

    private static Set<String> listed(String schema, String field) {
        Object values = map(map(map(SCHEMAS.get(schema)).get("properties")).get(field)).get("enum");
        assertInstanceOf(List.class, values);
        Set<String> names = new TreeSet<>();
        for (Object value : (List<?>) Required.value(values)) names.add(String.valueOf(value));
        return names;
    }

    private static Set<String> names(Enum<?>[] values) {
        Set<String> names = new TreeSet<>();
        for (Enum<?> value : values) names.add(Required.value(value).name());
        return names;
    }

    /** The X-Scheduler-Version header names the contract this build serves (spec 1.11.0). */
    @Test void theVersionHeaderNamesTheSpecVersion() {
        assertEquals(map(SPEC.get("info")).get("version"), dev.waterflex.scheduler.ApiVersionHeader.SPEC_VERSION);
    }

    /** Every error example in the spec, inline or named, carries its code's retry rule (spec 1.11.0). */
    @Test void everyErrorExampleCarriesItsCodesRetryRule() {
        List<String> checked = new ArrayList<>();
        errorExamples(SPEC, "$", checked);
        assertTrue(checked.size() >= 15, "error examples found: " + checked);
    }

    private static void errorExamples(@Nullable Object node, String where, List<String> checked) {
        if (node instanceof Map<?, ?> object) {
            if (object.get("error") instanceof String code && object.containsKey("message")) {
                assertEquals(PublicResponses.ErrorCode.valueOf(code).retryable(), object.get("retryable"), where + " retryable");
                checked.add(where);
            }
            object.forEach((key, value) -> errorExamples(value, where + "." + key, checked));
        } else if (node instanceof List<?> items) {
            for (int index = 0; index < items.size(); index++) errorExamples(items.get(index), where + "[" + index + "]", checked);
        }
    }

    static String example(String name) {
        return CalculationJson.write(Required.value(map(EXAMPLES.get(name)).get("value")));
    }

    @Test void everySpecExampleParsesStrictlyAndRoundTrips() {
        int checked = 0;
        for (String key : EXAMPLES.keySet()) {
            String name = Required.value(key);
            Class<? extends Record> type = Required.value(TYPES.get(name), "Java type for example " + name);
            Record parsed = Required.value(PublicRequests.read(example(name), type));
            assertEquals(parsed, PublicRequests.read(CalculationJson.write(parsed), type), name + " round trip");
            checked++;
        }
        assertTrue(checked >= 8);
    }

    /** Edits one parsed copy of the valid example. */
    private interface Change { void apply(ObjectNode request); }

    private static void rejected(String why, Change change) {
        ObjectNode request = object(CalculationJson.tree(example("DailyProposalRequest")));
        change.apply(request);
        String json = CalculationJson.write(request);
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(json, PublicRequests.DailyProposalRequest.class), why);
    }

    private static ObjectNode object(@Nullable JsonNode node) {
        assertInstanceOf(ObjectNode.class, node);
        return (ObjectNode) Required.value(node);
    }

    private static ObjectNode child(ObjectNode parent, String field) { return object(parent.get(field)); }
    private static ObjectNode snapshot(ObjectNode request) { return child(request, "snapshot"); }
    private static ObjectNode element(ObjectNode request, String list, int index) {
        JsonNode items = snapshot(request).get(list);
        assertInstanceOf(ArrayNode.class, items);
        return object(((ArrayNode) Required.value(items)).get(index));
    }
    private static ObjectNode day(ObjectNode request, int index) { return element(request, "technicianDays", index); }
    private static ObjectNode appointment(ObjectNode request, int index) { return element(request, "appointments", index); }

    @Test void strictReadingRejectsWhatTheSpecForbids() {
        PublicRequests.read(example("DailyProposalRequest"), PublicRequests.DailyProposalRequest.class);
        rejected("tenant in request", request -> { request.put("tenantId", "acme-water"); });
        rejected("unknown field", request -> { request.put("surprise", 1); });
        rejected("numeric money", request -> { child(snapshot(request), "rates").put("regularHourly", 20); });
        // The cost rate contract: at most four decimal places, 500 an hour and 25 a mile.
        rejected("five-place hourly rate", request -> { child(snapshot(request), "rates").put("regularHourly", "20.00001"); });
        rejected("hourly rate above its cap", request -> { child(snapshot(request), "rates").put("overtimeHourly", "500.0001"); });
        rejected("mileage rate above its cap", request -> { child(snapshot(request), "rates").put("mileagePerMile", "26"); });
        rejected("five-place mileage rate", request -> { child(snapshot(request), "rates").put("mileagePerMile", "0.65555"); });
        ObjectNode atCaps = object(CalculationJson.tree(example("DailyProposalRequest")));
        child(snapshot(atCaps), "rates").put("regularHourly", "500").put("overtimeHourly", "499.9999").put("mileagePerMile", "25");
        PublicRequests.read(CalculationJson.write(atCaps), PublicRequests.DailyProposalRequest.class);
        rejected("noncanonical decimal", request -> { child(snapshot(request), "rates").put("travelBufferPct", "0.20"); });
        rejected("missing policy", request -> { snapshot(request).remove("policy"); });
        rejected("missing fairness budget", request -> { child(snapshot(request), "policy").remove("fairnessBudget"); });
        rejected("numeric fairness budget", request -> { child(snapshot(request), "policy").put("fairnessBudget", 0.02); });
        rejected("fairness budget above one", request -> { child(snapshot(request), "policy").put("fairnessBudget", "1.5"); });
        rejected("missing daily search", request -> { child(snapshot(request), "policy").remove("dailySearch"); });
        rejected("null daily search", request -> { child(snapshot(request), "policy").putNull("dailySearch"); });
        rejected("benchmark-only daily search", request -> { child(snapshot(request), "policy").put("dailySearch", "KOPT"); });
        rejected("lowercase daily search", request -> { child(snapshot(request), "policy").put("dailySearch", "tabu_kopt"); });
        rejected("numeric daily search", request -> { child(snapshot(request), "policy").put("dailySearch", 1); });
        rejected("missing cost search time", request -> { child(snapshot(request), "policy").remove("costSearchSeconds"); });
        rejected("null cost search time", request -> { child(snapshot(request), "policy").putNull("costSearchSeconds"); });
        rejected("missing fairness search time", request -> { child(snapshot(request), "policy").remove("fairnessSearchSeconds"); });
        rejected("null fairness search time", request -> { child(snapshot(request), "policy").putNull("fairnessSearchSeconds"); });
        rejected("cost search under five seconds", request -> { child(snapshot(request), "policy").put("costSearchSeconds", 4); });
        rejected("cost search over 240 seconds", request -> { child(snapshot(request), "policy").put("costSearchSeconds", 241); });
        rejected("fractional cost search time", request -> { child(snapshot(request), "policy").put("costSearchSeconds", 2.5); });
        rejected("string cost search time", request -> { child(snapshot(request), "policy").put("costSearchSeconds", "10"); });
        rejected("negative fairness search time", request -> { child(snapshot(request), "policy").put("fairnessSearchSeconds", -1); });
        rejected("search times over 240 together", request -> { child(snapshot(request), "policy").put("costSearchSeconds", 200).put("fairnessSearchSeconds", 41); });
        rejected("zero unimproved search time", request -> { child(snapshot(request), "policy").put("unimprovedSearchSeconds", 0); });
        rejected("negative unimproved search time", request -> { child(snapshot(request), "policy").put("unimprovedSearchSeconds", -1); });
        rejected("unimproved search longer than the cost search", request -> { child(snapshot(request), "policy").put("costSearchSeconds", 10).put("unimprovedSearchSeconds", 11); });
        rejected("string unimproved search time", request -> { child(snapshot(request), "policy").put("unimprovedSearchSeconds", "5"); });
        rejected("missing booking deadline", request -> { child(snapshot(request), "policy").remove("bookingDeadlineMs"); });
        rejected("null booking deadline", request -> { child(snapshot(request), "policy").putNull("bookingDeadlineMs"); });
        rejected("booking deadline under one second", request -> { child(snapshot(request), "policy").put("bookingDeadlineMs", 999); });
        rejected("booking deadline over five seconds", request -> { child(snapshot(request), "policy").put("bookingDeadlineMs", 5001); });
        rejected("string booking deadline", request -> { child(snapshot(request), "policy").put("bookingDeadlineMs", "4000"); });
        rejected("missing window threshold", request -> { child(snapshot(request), "policy").remove("regularWindowThreshold"); });
        rejected("null window threshold", request -> { child(snapshot(request), "policy").putNull("regularWindowThreshold"); });
        rejected("negative window threshold", request -> { child(snapshot(request), "policy").put("regularWindowThreshold", -1); });
        rejected("window threshold over the bound", request -> { child(snapshot(request), "policy").put("regularWindowThreshold", PublicTypes.Policy.MAX_REGULAR_WINDOW_THRESHOLD + 1); });
        rejected("fractional window threshold", request -> { child(snapshot(request), "policy").put("regularWindowThreshold", 2.5); });
        rejected("shared utilization threshold", request -> { child(snapshot(request), "policy").put("utilizationThreshold", "0.85"); });
        rejected("null required integer", request -> { day(request, 0).putNull("maxPaidMinutes"); });
        rejected("string integer", request -> { day(request, 0).put("maxPaidMinutes", "540"); });
        rejected("missing absences", request -> { day(request, 0).remove("absences"); });
        rejected("missing lastModified", request -> { day(request, 0).remove("lastModified"); });
        rejected("missing plannedStart", request -> { appointment(request, 0).remove("plannedStart"); });
        rejected("uppercase request ID", request -> { request.put("requestId", "3B1F6C1E-2A7D-4F0E-8C52-9A1D7E6B4C21"); });
        rejected("day outside serviceDate", request -> { request.put("serviceDate", "2026-10-13"); });
        rejected("appointment without technician-day", request -> { appointment(request, 1).put("technicianId", "tech-9"); });
        rejected("duplicate sequence", request -> { appointment(request, 1).put("sequence", 0); });
        rejected("duplicate appointment", request -> { appointment(request, 1).put("id", "appt-7"); });
        rejected("lat without lng", request -> { child(appointment(request, 0), "location").remove("lng"); });
        rejected("empty location", request -> { appointment(request, 0).putObject("location"); });
        rejected("unknown time zone", request -> { snapshot(request).put("timeZone", "Mars/Base"); });
        rejected("day for unknown technician", request -> { day(request, 1).put("technicianId", "tech-9"); });
        rejected("window ends before it starts", request -> { child(appointment(request, 0), "window").put("end", "2026-10-12T07:00:00-05:00"); });
        String valid = example("DailyProposalRequest");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(valid.replaceFirst("\\{","{\"requestId\":\"3b1f6c1e-2a7d-4f0e-8c52-9a1d7e6b4c21\",")), PublicRequests.DailyProposalRequest.class), "duplicate key");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(valid + "{}", PublicRequests.DailyProposalRequest.class), "trailing tokens");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read("null", PublicRequests.DailyProposalRequest.class), "null document");
    }

    @Test void responseTypesRefuseWhatTheContractNeverSends() {
        String proposal = example("DailyProposal");
        PublicRequests.read(proposal, PublicResponses.DailyProposal.class);
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(proposal.replace("\"overtimeMinutes\":0", "\"overtimeMinutes\":1")), PublicResponses.DailyProposal.class));
        var offers = PublicRequests.read(example("OfferSet"), PublicResponses.OfferSet.class);
        List<PublicResponses.Offer> five = new ArrayList<>();
        for (int i = 0; i < 5; i++) five.add(Required.value(offers.offers().getFirst()));
        assertThrows(IllegalArgumentException.class, () -> new PublicResponses.OfferSet(offers.offerSetId(), offers.expiresAt(), five, true, offers.skippedTechnicianDays(), offers.refinement(), offers.incompleteDates(), offers.refinementStop(), offers.regularWindowsFound(), offers.stageTimings()));
        List<PublicResponses.Offer> twice = Required.value(List.of(Required.value(offers.offers().getFirst()), Required.value(offers.offers().getFirst())));
        assertThrows(IllegalArgumentException.class, () -> new PublicResponses.OfferSet(offers.offerSetId(), offers.expiresAt(), twice, true, offers.skippedTechnicianDays(), offers.refinement(), offers.incompleteDates(), offers.refinementStop(), offers.regularWindowsFound(), offers.stageTimings()));
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read("{\"requestId\":\"0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d\",\"technicianDays\":[]}", PublicRequests.CommitRequest.class));
    }

    @Test void aProposalSaysNoLowerBoundWhenNoneWasWorkedOut() {
        String current = example("DailyProposal");
        assertTrue(current.contains(",\"costLowerBoundCents\":18710"), current);
        assertEquals(18_710L, PublicRequests.read(current, PublicResponses.DailyProposal.class).costLowerBoundCents());
        var without = PublicRequests.read(Required.value(current.replace(",\"costLowerBoundCents\":18710", "")), PublicResponses.DailyProposal.class);
        assertNull(without.costLowerBoundCents());
        assertFalse(CalculationJson.write(without).contains("costLowerBoundCents"), "left out, never sent as 0 or null");
        PublicRequests.read(Required.value(current.replace("18710", "18942")), PublicResponses.DailyProposal.class);
        for (String bound : List.of("18943", "-1"))
            assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("18710", bound)), PublicResponses.DailyProposal.class), bound);
    }

    @Test void aRouteSaysHowBusyItsTechnicianIsOrNothing() {
        String current = example("DailyProposal"), minutes = "\"paidMinutes\":108,\"regularMinutes\":540,";
        assertTrue(current.contains(minutes), current);
        var route = Required.value(PublicRequests.read(current, PublicResponses.DailyProposal.class).routes().getFirst());
        assertEquals(List.of(108L, 540L), List.of(Required.value(route.paidMinutes()), Required.value(route.regularMinutes())));
        var before = PublicRequests.read(Required.value(current.replace(minutes, "")), PublicResponses.DailyProposal.class);
        assertNull(Required.value(before.routes().getFirst()).paidMinutes());
        assertFalse(CalculationJson.write(Required.value(before.routes().getFirst())).contains("Minutes"), "left out in a proposal stored before 1.17.0, never sent as 0 or null");
        for (String wrong : List.of("\"paidMinutes\":108,", "\"regularMinutes\":540,", "\"paidMinutes\":541,\"regularMinutes\":540,", "\"paidMinutes\":-1,\"regularMinutes\":540,"))
            assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace(minutes, wrong)), PublicResponses.DailyProposal.class), wrong);
    }

    @Test void anOfferSetStoredBeforeTheRefinementFieldReplaysWithoutInventingOne() {
        String current = example("OfferSet");
        assertTrue(current.contains("\"refinement\":\"SHORTENED\""), current);
        // An offer set from before 1.2.0 has no refinement, so none of what 1.5.0 says about a SHORTENED one either.
        String stored = Required.value(current.replace("\"refinement\":\"SHORTENED\",", "").replace("\"refinementStop\":\"CAP\",", ""));
        var old = PublicRequests.read(stored, PublicResponses.OfferSet.class);
        assertNull(old.refinement(), "an offer set from before 1.2.0 has no refinement");
        assertFalse(CalculationJson.write(old).contains("\"refinement\""), "and its replay leaves the field out rather than sending null");
        assertTrue(CalculationJson.write(PublicRequests.read(current, PublicResponses.OfferSet.class)).contains("\"refinement\":\"SHORTENED\""));
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("SHORTENED", "PARTIAL")), PublicResponses.OfferSet.class));
    }

    @Test void anOfferSetStoredBeforeIncompleteDatesReplaysWithoutThemAndTheListIsChecked() {
        String current = example("OfferSet");
        assertTrue(current.contains("\"incompleteDates\":[],"), current);
        var old = PublicRequests.read(Required.value(current.replace("\"incompleteDates\":[],", "")), PublicResponses.OfferSet.class);
        assertNull(old.incompleteDates(), "an offer set from before 1.3.0 has no incomplete dates");
        assertFalse(CalculationJson.write(old).contains("incompleteDates"), "and its replay leaves the field out rather than sending null");
        String incomplete = Required.value(current.replace("\"searchComplete\":true", "\"searchComplete\":false"));
        var listed = PublicRequests.read(Required.value(incomplete.replace("\"incompleteDates\":[]", "\"incompleteDates\":[\"2026-10-12\",\"2026-10-13\"]")),
                PublicResponses.OfferSet.class);
        assertEquals(List.of(java.time.LocalDate.parse("2026-10-12"), java.time.LocalDate.parse("2026-10-13")), listed.incompleteDates());
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(incomplete.replace("\"incompleteDates\":[]",
                "\"incompleteDates\":[\"2026-10-13\",\"2026-10-12\"]")), PublicResponses.OfferSet.class), "out of order");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(incomplete.replace("\"incompleteDates\":[]",
                "\"incompleteDates\":[\"2026-10-12\",\"2026-10-12\"]")), PublicResponses.OfferSet.class), "repeated");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("\"incompleteDates\":[]",
                "\"incompleteDates\":[\"2026-10-12\"]")), PublicResponses.OfferSet.class), "a complete search lists none");
    }

    @Test void anOfferSetSaysHowLongItsStagesTookAndAnOlderOneReplaysWithoutTimings() {
        String current = example("OfferSet");
        assertTrue(current.contains("\"stageTimings\":{\"insertionMs\":38,\"refinementMs\":250}"), current);
        var read = PublicRequests.read(current, PublicResponses.OfferSet.class);
        assertEquals(new PublicResponses.StageTimings(38L, 250L), read.stageTimings());
        var noRefinement = PublicRequests.read(Required.value(current.replace(",\"refinementMs\":250", "")), PublicResponses.OfferSet.class);
        assertNull(Required.value(noRefinement.stageTimings()).refinementMs());
        assertFalse(CalculationJson.write(noRefinement).contains("refinementMs"), "a refinement that never started is left out, never sent as 0 or null");
        var old = PublicRequests.read(Required.value(current.replace(",\"stageTimings\":{\"insertionMs\":38,\"refinementMs\":250}", "")), PublicResponses.OfferSet.class);
        assertNull(old.stageTimings(), "an offer set from before 1.14.0 has no timings");
        assertFalse(CalculationJson.write(old).contains("stageTimings"), "and its replay leaves them out rather than sending null");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("\"insertionMs\":38", "\"insertionMs\":-1")),
                PublicResponses.OfferSet.class), "negative");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("{\"insertionMs\":38,", "{")),
                PublicResponses.OfferSet.class), "insertionMs is required");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("\"refinementMs\":250", "\"refinementMs\":250,\"routingMs\":1")),
                PublicResponses.OfferSet.class), "unknown field");
    }

    @Test void anOfferSetSaysWhatStoppedAShortenedRefinementAndHowManyWindowsTheFirstPassFound() {
        String current = example("OfferSet");
        assertTrue(current.contains("\"refinementStop\":\"CAP\""), current);
        assertTrue(current.contains("\"regularWindowsFound\":7"), current);
        var read = PublicRequests.read(current, PublicResponses.OfferSet.class);
        assertEquals(PublicResponses.RefinementStop.CAP, read.refinementStop());
        assertEquals(7, read.regularWindowsFound());
        var old = PublicRequests.read(Required.value(current.replace("\"refinementStop\":\"CAP\",", "").replace("\"regularWindowsFound\":7,", "")), PublicResponses.OfferSet.class);
        assertNull(old.refinementStop(), "an offer set from before 1.5.0 has no stop");
        assertNull(old.regularWindowsFound(), "nor a window count");
        String replayed = CalculationJson.write(old);
        assertFalse(replayed.contains("refinementStop") || replayed.contains("regularWindowsFound"), "and its replay leaves both out rather than sending null");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("\"refinement\":\"SHORTENED\"", "\"refinement\":\"COMPLETE\"")),
                PublicResponses.OfferSet.class), "only a SHORTENED refinement has a stop");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("\"refinementStop\":\"CAP\"", "\"refinementStop\":\"BUDGET\"")),
                PublicResponses.OfferSet.class), "unknown stop");
        assertThrows(IllegalArgumentException.class, () -> PublicRequests.read(Required.value(current.replace("\"regularWindowsFound\":7", "\"regularWindowsFound\":-1")),
                PublicResponses.OfferSet.class), "a negative count");
        var deadline = PublicRequests.read(Required.value(current.replace("\"refinementStop\":\"CAP\"", "\"refinementStop\":\"DEADLINE\"")), PublicResponses.OfferSet.class);
        assertEquals(PublicResponses.RefinementStop.DEADLINE, deadline.refinementStop());
    }
}
