-- Each client's lunch rule is dated, as weekly availability is (spec 1.13.0): a version applies from its effectiveDate
-- (midnight UTC of the date, as technician_availability_version stores it) until the next one. A change normally starts
-- the day after the client's booking horizon cap, so no booked day moves under a rule it was not planned with; an admin
-- can start it sooner only when no booked day stops holding. Every client keeps its current rule as a 1900-01-01
-- version, so every date has exactly one rule.
CREATE TABLE client_lunch_rule (
  id TEXT PRIMARY KEY,
  "clientId" TEXT NOT NULL REFERENCES client_solver_settings("clientId") ON DELETE CASCADE,
  "effectiveDate" TIMESTAMP(3) NOT NULL,
  enabled BOOLEAN NOT NULL,
  "durationMinutes" INTEGER NOT NULL CHECK ("durationMinutes" BETWEEN 15 AND 180),
  "earliestStartMinute" INTEGER NOT NULL CHECK ("earliestStartMinute" BETWEEN 0 AND 1440),
  "latestEndMinute" INTEGER NOT NULL CHECK ("latestEndMinute" BETWEEN 0 AND 1440),
  "order" TEXT NOT NULL CONSTRAINT client_lunch_rule_order CHECK ("order" IN ('LUNCH_THEN_DRIVE', 'DRIVE_THEN_LUNCH')),
  CONSTRAINT client_lunch_rule_window CHECK ("earliestStartMinute" + "durationMinutes" <= "latestEndMinute"),
  CONSTRAINT client_lunch_rule_midnight CHECK ("effectiveDate" = date_trunc('day', "effectiveDate")),
  CONSTRAINT client_lunch_rule_client_date_key UNIQUE ("clientId", "effectiveDate")
);

INSERT INTO client_lunch_rule (id, "clientId", "effectiveDate", enabled, "durationMinutes", "earliestStartMinute", "latestEndMinute", "order")
SELECT 'initial-' || "clientId", "clientId", TIMESTAMP '1900-01-01', "lunchEnabled", "lunchDurationMinutes", "lunchEarliestStartMinute",
  "lunchLatestEndMinute", "lunchOrder"
FROM client_solver_settings;

DROP TRIGGER client_lunch_changed ON client_solver_settings;
DROP FUNCTION client_lunch_changed();
ALTER TABLE client_solver_settings
  DROP CONSTRAINT client_solver_settings_lunch_window,
  DROP COLUMN "lunchEnabled",
  DROP COLUMN "lunchDurationMinutes",
  DROP COLUMN "lunchEarliestStartMinute",
  DROP COLUMN "lunchLatestEndMinute",
  DROP COLUMN "lunchOrder";

-- The lunch is part of every technician-day the portal sends, so adding, changing or removing a version changes the
-- facts of each of the client's technicians and moves their days' lastModified, as the single rule did.
CREATE FUNCTION client_lunch_rule_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_client TEXT;
  v_technician TEXT;
BEGIN
  FOR v_client IN
    SELECT DISTINCT c FROM unnest(ARRAY[
      CASE WHEN TG_OP <> 'INSERT' THEN OLD."clientId" END,
      CASE WHEN TG_OP <> 'DELETE' THEN NEW."clientId" END]) AS c
    WHERE c IS NOT NULL ORDER BY 1
  LOOP
    FOR v_technician IN SELECT t.id FROM technician t WHERE t."clientId" = v_client ORDER BY 1 LOOP
      PERFORM technician_facts_changed(v_technician);
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER client_lunch_rule_changed AFTER INSERT OR UPDATE OR DELETE ON client_lunch_rule
  FOR EACH ROW EXECUTE FUNCTION client_lunch_rule_changed();
