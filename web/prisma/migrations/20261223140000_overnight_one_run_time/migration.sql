-- A client has one overnight run time, which can be switched off and on (the owner's decision, 2026-12-23). A client with
-- several keeps the earliest after midnight. The row is saved like the other tabs of Optimizer Settings: under a version,
-- so a save over a newer one is refused. When the times there are now were saved is not known, so they have no saved time.
--
-- The rows deleted first leave their live update triggers waiting for the commit, and Postgres alters no table with
-- triggers still waiting, so here they run with each statement.
SET CONSTRAINTS ALL IMMEDIATE;

DELETE FROM client_overnight_time AS later USING client_overnight_time AS earlier
  WHERE later."clientId" = earlier."clientId" AND later."localMinute" > earlier."localMinute";

-- A client with run times ran at them, so its run is on.
ALTER TABLE client_overnight_time
  DROP CONSTRAINT client_overnight_time_pkey,
  ADD PRIMARY KEY ("clientId"),
  ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  ADD COLUMN "savedAt" TIMESTAMPTZ(6);
ALTER TABLE client_overnight_time ALTER COLUMN enabled DROP DEFAULT;

-- The metro days a run is going to optimize, in the order it takes them, worked out before the first of them. With the
-- days it has recorded (portal_overnight_day) they say how far it is: the first without a record is the one it is on.
CREATE TABLE portal_overnight_planned_day (
  "runId" UUID NOT NULL REFERENCES portal_overnight_run(id) ON DELETE CASCADE,
  "position" INTEGER NOT NULL CHECK ("position" >= 0),
  "metroId" TEXT NOT NULL REFERENCES metro(id) ON DELETE RESTRICT,
  "serviceDate" DATE NOT NULL,
  PRIMARY KEY ("runId", "position"),
  UNIQUE ("runId", "metroId", "serviceDate")
);

-- As a run's recorded days do, so a page that shows the run draws its days as soon as they are known.
CREATE CONSTRAINT TRIGGER portal_overnight_planned_day_portal_changed AFTER INSERT OR UPDATE OR DELETE ON portal_overnight_planned_day
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('overnight', 'runId', 'SELECT "clientId" FROM {s}.portal_overnight_run WHERE id = $1::uuid');
