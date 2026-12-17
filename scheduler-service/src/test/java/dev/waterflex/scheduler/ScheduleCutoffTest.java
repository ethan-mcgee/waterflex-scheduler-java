package dev.waterflex.scheduler;

import org.junit.jupiter.api.Test;
import java.time.Instant;
import java.time.ZoneId;
import java.time.LocalDate;

import static org.junit.jupiter.api.Assertions.*;

class ScheduleCutoffTest {
    @Test
    void precedingDayIsNotFrozen() {
        LocalDate monday = Required.value(LocalDate.parse("2026-09-21"));
        assertFalse(ScheduleCutoff.frozen(monday, Required.value(Instant.parse("2026-09-20T11:00:00Z")), Required.value(ZoneId.of("America/Chicago"))));
    }

    @Test
    void freezesAtSixAmChicagoOnServiceDay() {
        LocalDate monday = Required.value(LocalDate.parse("2026-09-21"));
        assertFalse(ScheduleCutoff.frozen(monday, Required.value(Instant.parse("2026-09-21T10:59:59Z")), Required.value(ZoneId.of("America/Chicago"))));
        assertTrue(ScheduleCutoff.frozen(monday, Required.value(Instant.parse("2026-09-21T11:00:00Z")), Required.value(ZoneId.of("America/Chicago"))));
    }

    @Test
    void daylightSavingFallBackUsesLocalSixAm() {
        LocalDate fallBack = Required.value(LocalDate.parse("2026-11-01"));
        assertFalse(ScheduleCutoff.frozen(fallBack, Required.value(Instant.parse("2026-11-01T11:59:59Z")), Required.value(ZoneId.of("America/Chicago"))));
        assertTrue(ScheduleCutoff.frozen(fallBack, Required.value(Instant.parse("2026-11-01T12:00:00Z")), Required.value(ZoneId.of("America/Chicago"))));
    }

    @Test
    void daylightSavingSpringForwardUsesLocalSixAm() {
        LocalDate springForward = Required.value(LocalDate.parse("2026-03-08"));
        assertFalse(ScheduleCutoff.frozen(springForward, Required.value(Instant.parse("2026-03-08T10:59:59Z")), Required.value(ZoneId.of("America/Chicago"))));
        assertTrue(ScheduleCutoff.frozen(springForward, Required.value(Instant.parse("2026-03-08T11:00:00Z")), Required.value(ZoneId.of("America/Chicago"))));
    }

    @Test
    void freezesAtSixAmInTheMetrosOwnZone() {
        LocalDate monday = Required.value(LocalDate.parse("2026-09-21"));
        ZoneId pacific = Required.value(ZoneId.of("America/Los_Angeles"));
        // 6 a.m. Pacific daylight time is 13:00 UTC, two hours after the Central cutoff.
        assertFalse(ScheduleCutoff.frozen(monday, Required.value(Instant.parse("2026-09-21T12:59:59Z")), pacific));
        assertTrue(ScheduleCutoff.frozen(monday, Required.value(Instant.parse("2026-09-21T13:00:00Z")), pacific));
        assertEquals(Required.value(Instant.parse("2026-09-21T15:00:00Z")), ScheduleCutoff.localMinute(monday, 480, false, pacific));
        ZoneId phoenix = Required.value(ZoneId.of("America/Phoenix"));
        // Arizona keeps standard time all year: 8 a.m. is 15:00 UTC in both March and November.
        assertEquals(Required.value(Instant.parse("2026-03-09T15:00:00Z")), ScheduleCutoff.localMinute(Required.value(LocalDate.parse("2026-03-09")), 480, false, phoenix));
        assertEquals(Required.value(Instant.parse("2026-11-02T15:00:00Z")), ScheduleCutoff.localMinute(Required.value(LocalDate.parse("2026-11-02")), 480, false, phoenix));
    }

    @Test
    void localIntervalsCoverBothRepeatedHours() {
        LocalDate fallBack = Required.value(LocalDate.parse("2026-11-01"));
        assertEquals(Required.value(Instant.parse("2026-11-01T14:00:00Z")), ScheduleCutoff.localMinute(fallBack, 480, false, Required.value(ZoneId.of("America/Chicago"))));
        assertEquals(Required.value(Instant.parse("2026-11-01T06:30:00Z")), ScheduleCutoff.localMinute(fallBack, 90, false, Required.value(ZoneId.of("America/Chicago"))));
        assertEquals(Required.value(Instant.parse("2026-11-01T07:30:00Z")), ScheduleCutoff.localMinute(fallBack, 90, true, Required.value(ZoneId.of("America/Chicago"))));
    }
}
