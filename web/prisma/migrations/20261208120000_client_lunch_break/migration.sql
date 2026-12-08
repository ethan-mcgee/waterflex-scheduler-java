-- Each client's unpaid lunch break (spec 1.13.0): when enabled, every technician-day whose shift contains the whole
-- window and whose approved time off does not overlap it gets lunchDurationMinutes of unpaid lunch, starting no earlier
-- than lunchEarliestStartMinute and ending no later than lunchLatestEndMinute (America/Chicago wall-clock minutes, as
-- shifts are stored). The scheduler picks each technician's own lunch time. Every client starts with lunch off and the
-- owner's example rule of one hour between 10:30 and 13:30.
ALTER TABLE client_solver_settings
  ADD COLUMN "lunchEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lunchDurationMinutes" INTEGER NOT NULL DEFAULT 60 CHECK ("lunchDurationMinutes" BETWEEN 15 AND 180),
  ADD COLUMN "lunchEarliestStartMinute" INTEGER NOT NULL DEFAULT 630 CHECK ("lunchEarliestStartMinute" BETWEEN 0 AND 1440),
  ADD COLUMN "lunchLatestEndMinute" INTEGER NOT NULL DEFAULT 810 CHECK ("lunchLatestEndMinute" BETWEEN 0 AND 1440),
  ADD CONSTRAINT client_solver_settings_lunch_window
    CHECK ("lunchEarliestStartMinute" + "lunchDurationMinutes" <= "lunchLatestEndMinute");

-- The lunch is part of every technician-day the portal sends, so a change to the rule changes the facts of each of the
-- client's technicians and moves their days' lastModified, as a shift change does.
CREATE FUNCTION client_lunch_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_technician TEXT;
BEGIN
  IF (OLD."lunchEnabled", OLD."lunchDurationMinutes", OLD."lunchEarliestStartMinute", OLD."lunchLatestEndMinute")
     IS DISTINCT FROM (NEW."lunchEnabled", NEW."lunchDurationMinutes", NEW."lunchEarliestStartMinute", NEW."lunchLatestEndMinute") THEN
    FOR v_technician IN SELECT t.id FROM technician t WHERE t."clientId" = NEW."clientId" ORDER BY 1 LOOP
      PERFORM technician_facts_changed(v_technician);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER client_lunch_changed AFTER UPDATE ON client_solver_settings FOR EACH ROW EXECUTE FUNCTION client_lunch_changed();
