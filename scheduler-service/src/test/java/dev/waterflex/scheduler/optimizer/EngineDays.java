package dev.waterflex.scheduler.optimizer;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.waterflex.scheduler.Monetary;
import dev.waterflex.scheduler.Required;
import java.time.Duration;
import java.time.Instant;
import java.util.*;
import org.jspecify.annotations.Nullable;

/** Writes a day plan in the Rust engine's day format, version 1 ({@code scheduler-rs/crates/engine/src/day.rs}). */
final class EngineDays {
    private static final JsonNodeFactory JSON = Required.value(JsonNodeFactory.instance);
    private EngineDays() { }

    /** The day with every time in whole seconds after {@code origin}; a time with a fraction of a second is refused. */
    static ObjectNode day(String name, DayPlan plan, Instant origin) {
        ObjectNode day = JSON.objectNode();
        day.put("version", 1).put("name", name);
        day.putObject("rates").put("regularHourly", units(plan.getRegularHourly())).put("overtimeHourly", units(plan.getOvertimeHourly()))
                .put("mileagePerMile", units(plan.getMileagePerMile()));
        PlanFacts.ArrivalBuffer buffer = plan.getArrivalBuffer();
        if (buffer.none()) day.putNull("arrivalBuffer");
        else day.putObject("arrivalBuffer").put("percent", buffer.percent()).put("minMinutes", buffer.minMinutes()).put("maxMinutes", buffer.maxMinutes());
        Map<String, Integer> numbers = new HashMap<>();
        for (PlanVisit visit : plan.getVisits()) numbers.put(visit.getId(), numbers.size());
        ArrayNode technicians = day.putArray("technicians");
        for (TechRoute route : plan.getRoutes()) technicians.add(technician(Required.value(route), numbers, origin));
        ArrayNode visits = day.putArray("visits");
        for (PlanVisit visit : plan.getVisits()) {
            ObjectNode each = visits.addObject();
            each.put("id", visit.getId()).put("service", visit.getServiceId()).put("minutes", visit.getDurationMinutes());
            each.set("window", span(visit.getWindowStart(), visit.getWindowEnd(), origin));
        }
        ArrayNode onward = day.putArray("onward"), homeward = day.putArray("homeward");
        List<String> places = new ArrayList<>();
        for (TechRoute route : plan.getRoutes()) places.add(route.getId());
        for (PlanVisit visit : plan.getVisits()) places.add(visit.getId());
        for (String from : places) {
            ArrayNode row = Required.value(onward.addArray());
            for (PlanVisit to : plan.getVisits()) leg(row, plan, from + ">" + to.getId());
        }
        for (PlanVisit from : plan.getVisits()) {
            ArrayNode row = Required.value(homeward.addArray());
            for (TechRoute to : plan.getRoutes()) leg(row, plan, from.getId() + ">" + to.getId() + ":return");
        }
        return day;
    }

    private static ObjectNode technician(TechRoute route, Map<String, Integer> numbers, Instant origin) {
        ObjectNode technician = JSON.objectNode();
        technician.put("id", route.getId());
        technician.set("shift", span(route.getShiftStart(), route.getShiftEnd(), origin));
        technician.put("maxPaidMinutes", route.getMaxDailyMinutes()).put("maxOvertimeMinutes", route.getMaxOvertimeMinutes());
        ArrayNode services = technician.putArray("services");
        for (String service : new TreeSet<>(route.getQualifiedServiceIds())) services.add(service);
        ArrayNode absences = technician.putArray("absences");
        for (TechRoute.Unavailable absence : route.getUnavailable()) absences.add(span(absence.start(), absence.end(), origin));
        TechRoute.@Nullable Lunch lunch = route.getLunch();
        if (lunch == null) technician.putNull("lunch");
        else {
            ObjectNode rule = technician.putObject("lunch");
            rule.set("window", span(lunch.earliestStart(), lunch.latestEnd(), origin));
            rule.put("minutes", lunch.durationMinutes()).put("order", lunch.order().name());
        }
        ArrayNode planned = technician.putArray("route");
        for (PlanVisit visit : route.getVisits()) planned.add(Required.value(numbers.get(visit.getId()), "visit number"));
        technician.put("locked", route.getPinnedPrefix());
        return technician;
    }

    /** Whole seconds after the origin. */
    static long seconds(Instant instant, Instant origin) {
        Duration after = Duration.between(origin, instant);
        if (after.getNano() != 0) throw new IllegalArgumentException("The day format has whole seconds");
        return after.getSeconds();
    }
    private static ArrayNode span(Instant start, Instant end, Instant origin) { return Required.value(JSON.arrayNode().add(seconds(start, origin)).add(seconds(end, origin))); }
    private static long units(java.math.BigDecimal rate) { return rate.movePointRight(Monetary.RATE_SCALE).longValueExact(); }
    private static void leg(ArrayNode row, DayPlan plan, String road) {
        DayPlan.@Nullable RoadLeg leg = plan.getMatrix().get(road);
        if (leg == null) row.addNull();
        else row.addArray().add(Monetary.bufferedMinutes(leg.seconds(), plan.getTravelBufferPct(), plan.getTravelBufferMinutes())).add(leg.meters());
    }
}
