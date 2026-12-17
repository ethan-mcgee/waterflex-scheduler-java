package dev.waterflex.scheduler;


import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;

/** Local clock rules in a metro's own time zone. There is no default zone: every caller names the metro's. */
public final class ScheduleCutoff {
    private ScheduleCutoff() { }

    /** A service day's routes freeze at 6 a.m. in the metro's time zone. */
    public static boolean frozen(LocalDate serviceDate, Instant now, ZoneId zone) {
        return !now.isBefore(serviceDate.atTime(6, 0).atZone(zone).toInstant());
    }

    /**
     * The instant of a local minute of {@code day} in {@code zone}. A minute repeated by a fall-back change is its first
     * occurrence for a start and its second for an end, so an interval covers both repeated hours; a minute skipped by a
     * spring-forward change moves forward by the gap.
     */
    public static Instant localMinute(LocalDate day, int minute, boolean endBoundary, ZoneId zone) {
        LocalDateTime local = day.atStartOfDay().plusMinutes(minute);
        var offsets = zone.getRules().getValidOffsets(local);
        if (offsets.isEmpty()) return Required.value(local.atZone(zone).toInstant());
        ZoneOffset chosen = endBoundary ? offsets.getLast() : offsets.getFirst();
        return Required.value(local.toInstant(chosen));
    }
}
