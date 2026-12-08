-- Which comes first when a technician takes the client's unpaid lunch at a customer (spec 1.13.0 LunchBreak.order):
-- LUNCH_THEN_DRIVE finishes the job, eats there and then drives on; DRIVE_THEN_LUNCH drives to the next customer and
-- eats before its job. Either way a lunch may still be taken off the clock at the start or end point. Every client
-- starts on LUNCH_THEN_DRIVE.
ALTER TABLE client_solver_settings
  ADD COLUMN "lunchOrder" TEXT NOT NULL DEFAULT 'LUNCH_THEN_DRIVE'
    CONSTRAINT client_solver_settings_lunch_order CHECK ("lunchOrder" IN ('LUNCH_THEN_DRIVE', 'DRIVE_THEN_LUNCH'));

-- The order is part of the lunch every technician-day carries, so changing it moves the client's technicians' facts,
-- as a change to the rest of the rule does.
CREATE OR REPLACE FUNCTION client_lunch_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_technician TEXT;
BEGIN
  IF (OLD."lunchEnabled", OLD."lunchDurationMinutes", OLD."lunchEarliestStartMinute", OLD."lunchLatestEndMinute", OLD."lunchOrder")
     IS DISTINCT FROM (NEW."lunchEnabled", NEW."lunchDurationMinutes", NEW."lunchEarliestStartMinute", NEW."lunchLatestEndMinute", NEW."lunchOrder") THEN
    FOR v_technician IN SELECT t.id FROM technician t WHERE t."clientId" = NEW."clientId" ORDER BY 1 LOOP
      PERFORM technician_facts_changed(v_technician);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
