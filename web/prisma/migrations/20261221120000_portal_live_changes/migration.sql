-- Open portal pages update by themselves when the data they show changes, whoever changed it: a dispatcher, a booking,
-- the scheduler or the overnight worker. Triggers announce each change on the database-wide channel portal_change as
-- "<schema>|<client>|<topic>"; the portal's web server listens and passes the hint to that client's open pages, which
-- check their version and reload only if it really moved. A hint carries no data, so a lost or extra one shows nothing
-- wrong. The schema is the changed table's, part of it because a test schema may share the database with another.
--
-- Topics:
--   schedule   what the schedule pages show: a technician, a technician-day's stamp (visits, shift overrides, time
--              off) or a job changed.
--   overnight  what the Optimize page's overnight plans show: a run's status, a run's day or a daily plan changed.
--
-- Postgres sends notifications at commit, and only once for identical ones in a transaction, so a commit that moves
-- twenty visits of one client sends one schedule hint. Nothing here changes a row.

CREATE FUNCTION portal_changed(p_schema TEXT, p_client TEXT, p_topic TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  -- A row whose owner is already gone (deleted in the same statement) has nobody left to tell.
  IF p_client IS NULL THEN RETURN; END IF;
  PERFORM pg_notify('portal_change', p_schema || '|' || p_client || '|' || p_topic);
END $$;

-- Rows that carry their client.
CREATE FUNCTION portal_client_row_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM portal_changed(TG_TABLE_SCHEMA::text, OLD."clientId", TG_ARGV[0]); END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW."clientId" IS DISTINCT FROM OLD."clientId") THEN
    PERFORM portal_changed(TG_TABLE_SCHEMA::text, NEW."clientId", TG_ARGV[0]);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER technician_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician
  FOR EACH ROW EXECUTE FUNCTION portal_client_row_changed('schedule');
CREATE TRIGGER portal_api_daily_proposal_portal_changed AFTER INSERT OR UPDATE OR DELETE ON portal_api_daily_proposal
  FOR EACH ROW EXECUTE FUNCTION portal_client_row_changed('overnight');

-- A run is written every 30 seconds while it works (its heartbeat and the request it is on); only a new run, a change of
-- status and a removed run change what a page shows.
CREATE TRIGGER portal_overnight_run_portal_changed AFTER INSERT OR DELETE ON portal_overnight_run
  FOR EACH ROW EXECUTE FUNCTION portal_client_row_changed('overnight');
CREATE TRIGGER portal_overnight_run_status_portal_changed AFTER UPDATE ON portal_overnight_run
  FOR EACH ROW WHEN ((OLD.status, OLD."clientId") IS DISTINCT FROM (NEW.status, NEW."clientId"))
  EXECUTE FUNCTION portal_client_row_changed('overnight');

-- A technician-day's stamp belongs to its technician's client.
CREATE FUNCTION technician_day_change_portal_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM portal_changed(TG_TABLE_SCHEMA::text, (SELECT "clientId" FROM technician WHERE id = OLD."technicianId"), 'schedule');
  ELSE
    PERFORM portal_changed(TG_TABLE_SCHEMA::text, (SELECT "clientId" FROM technician WHERE id = NEW."technicianId"), 'schedule');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER technician_day_change_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_day_change
  FOR EACH ROW EXECUTE FUNCTION technician_day_change_portal_changed();

-- A job belongs to its customer's client.
CREATE FUNCTION job_portal_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM portal_changed(TG_TABLE_SCHEMA::text, (SELECT "clientId" FROM customer WHERE id = OLD."customerId"), 'schedule'); END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW."customerId" IS DISTINCT FROM OLD."customerId") THEN
    PERFORM portal_changed(TG_TABLE_SCHEMA::text, (SELECT "clientId" FROM customer WHERE id = NEW."customerId"), 'schedule');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER job_portal_changed AFTER INSERT OR UPDATE OR DELETE ON job
  FOR EACH ROW EXECUTE FUNCTION job_portal_changed();

-- A run's day belongs to its run's client.
CREATE FUNCTION portal_overnight_day_portal_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM portal_changed(TG_TABLE_SCHEMA::text, (SELECT "clientId" FROM portal_overnight_run WHERE id = OLD."runId"), 'overnight');
  ELSE
    PERFORM portal_changed(TG_TABLE_SCHEMA::text, (SELECT "clientId" FROM portal_overnight_run WHERE id = NEW."runId"), 'overnight');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER portal_overnight_day_portal_changed AFTER INSERT OR UPDATE OR DELETE ON portal_overnight_day
  FOR EACH ROW EXECUTE FUNCTION portal_overnight_day_portal_changed();
