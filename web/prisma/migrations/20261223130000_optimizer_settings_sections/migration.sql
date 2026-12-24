-- The Optimizer Settings page saves booking and routing settings apart, one tab each. Each section keeps its own version,
-- so a save is refused only over a newer save of the same section, and the time it was last saved. Until now one form
-- saved every setting at once, so both sections start from that form's version and time.
ALTER TABLE client_solver_settings RENAME COLUMN version TO "bookingVersion";
ALTER TABLE client_solver_settings RENAME COLUMN "updatedAt" TO "bookingSavedAt";
ALTER TABLE client_solver_settings
  ADD COLUMN "routingVersion" INTEGER NOT NULL DEFAULT 0 CHECK ("routingVersion" >= 0),
  ADD COLUMN "routingSavedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp();

-- Booking searches and confirms have the same 5 second deadline for every client from here on (the owner's decision,
-- 2026-12-23; lib/clientSettings.ts BOOKING_DEADLINE_MS), so a client no longer keeps one of its own.
ALTER TABLE client_solver_settings DROP COLUMN "bookingDeadlineMs";

-- The share at which a weekday counts as booked out and the weekdays added past it belong to a dynamic horizon alone. The
-- page does not ask for them on a fixed one, so a client that never chose them has none, rather than values nobody picked.
-- Clients that have them keep them, whichever horizon they are on.
ALTER TABLE client_solver_settings
  ALTER COLUMN "horizonLeadWeekdays" DROP NOT NULL,
  ALTER COLUMN "horizonFullPercent" DROP NOT NULL,
  ADD CONSTRAINT client_solver_settings_dynamic_horizon
    CHECK ("horizonMode" = 'FIXED' OR ("horizonLeadWeekdays" IS NOT NULL AND "horizonFullPercent" IS NOT NULL));

-- Last, because a changed row leaves its live update trigger waiting for the commit, and Postgres alters no table with
-- triggers still waiting.
UPDATE client_solver_settings SET "routingVersion" = "bookingVersion", "routingSavedAt" = "bookingSavedAt";
