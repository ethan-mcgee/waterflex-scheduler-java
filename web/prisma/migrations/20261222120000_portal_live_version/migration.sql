-- Every open portal page follows changes made elsewhere (owner's rule, 2026-12-21). Building on
-- 20261221120000_portal_live_changes, each client now has a live version, a counter that moves once for every committed
-- transaction that changed any of its data, so any page can tell whether to reload by comparing one number. The hint on
-- the channel portal_change ("<schema>|<client>|<topic>") says which kind of data changed, so a page checks only for its
-- own topics; the counter makes the check exact, so a lost hint is caught by the page's timer.
--
-- Topics:
--   schedule      a technician, a technician-day's stamp, a job or a recurring series changed.
--   overnight     an overnight run's status, a run's day or a daily plan changed.
--   roster        a technician or their photo, qualifications, depot assignments, availability or shift overrides.
--   time_off      a time off request, one of its intervals or its analysis report.
--   branches      a dealership, a depot or a depot's endpoint policy.
--   settings      the solver settings, the overnight run times or the lunch rule.
--   reason_codes  a reason code (the service catalog).
--   accounts      an account, as imported.
--
-- Every trigger is a deferred constraint trigger: it runs at commit, after the transaction's other work, so the counter's
-- row lock is the last lock a transaction takes and is held only for its commit. Two transactions writing one client
-- then wait for each other briefly and never deadlock. Each client and topic is announced, and each client's counter
-- moved, at most once per transaction (transaction-local flags), so an import of many accounts costs one hint and one
-- update. Postgres sends notifications at commit, and a rolled back transaction sends none and moves no counter.

CREATE TABLE "portal_live_version" (
  "clientId" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  CONSTRAINT "portal_live_version_pkey" PRIMARY KEY ("clientId"),
  CONSTRAINT "portal_live_version_version_check" CHECK ("version" > 0)
);
ALTER TABLE "portal_live_version" ADD CONSTRAINT "portal_live_version_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The earlier triggers are replaced by deferred ones below.
DROP TRIGGER technician_portal_changed ON technician;
DROP TRIGGER portal_api_daily_proposal_portal_changed ON portal_api_daily_proposal;
DROP TRIGGER portal_overnight_run_portal_changed ON portal_overnight_run;
DROP TRIGGER portal_overnight_run_status_portal_changed ON portal_overnight_run;
DROP TRIGGER technician_day_change_portal_changed ON technician_day_change;
DROP TRIGGER job_portal_changed ON job;
DROP TRIGGER portal_overnight_day_portal_changed ON portal_overnight_day;
DROP FUNCTION portal_client_row_changed();
DROP FUNCTION technician_day_change_portal_changed();
DROP FUNCTION job_portal_changed();
DROP FUNCTION portal_overnight_day_portal_changed();

-- Announces one topic for one client and moves the client's counter, each once per transaction. A client that is gone
-- (its rows removed with it) has nobody left to tell and no counter to move.
CREATE OR REPLACE FUNCTION portal_changed(p_schema TEXT, p_client TEXT, p_topic TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  told TEXT := 'portal_live.t' || md5(p_schema || '|' || p_client || '|' || p_topic);
  moved TEXT := 'portal_live.v' || md5(p_schema || '|' || p_client);
BEGIN
  IF p_client IS NULL OR current_setting(told, true) = '1' THEN RETURN; END IF;
  PERFORM set_config(told, '1', true);
  PERFORM pg_notify('portal_change', p_schema || '|' || p_client || '|' || p_topic);
  IF current_setting(moved, true) = '1' THEN RETURN; END IF;
  PERFORM set_config(moved, '1', true);
  EXECUTE format('INSERT INTO %1$I.portal_live_version AS live ("clientId", version) SELECT $1, 1 WHERE EXISTS (SELECT 1 FROM %1$I.client WHERE id = $1) '
    'ON CONFLICT ("clientId") DO UPDATE SET version = live.version + 1', p_schema) USING p_client;
END $$;

-- A changed row's client, announced for each of the trigger's topics. Arguments: the topics, comma separated; the row's
-- column that leads to its client; and, unless that column is the client itself, the query from that column's value ($1)
-- to the client, with {s} for the table's schema. An update that moves a row to another client tells both.
CREATE FUNCTION portal_row_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  topics TEXT[] := string_to_array(TG_ARGV[0], ',');
  lookup TEXT := CASE WHEN TG_NARGS > 2 THEN replace(TG_ARGV[2], '{s}', quote_ident(TG_TABLE_SCHEMA)) END;
  old_key TEXT;
  new_key TEXT;
  key TEXT;
  client TEXT;
  topic TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_key := to_jsonb(OLD) ->> TG_ARGV[1]; END IF;
  IF TG_OP <> 'DELETE' THEN new_key := to_jsonb(NEW) ->> TG_ARGV[1]; END IF;
  FOREACH key IN ARRAY ARRAY[old_key, CASE WHEN new_key IS DISTINCT FROM old_key THEN new_key END] LOOP
    CONTINUE WHEN key IS NULL;
    IF lookup IS NULL THEN client := key; ELSE EXECUTE lookup INTO client USING key; END IF;
    FOREACH topic IN ARRAY topics LOOP
      PERFORM portal_changed(TG_TABLE_SCHEMA::text, client, topic);
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;

-- Rows that carry their client.
CREATE CONSTRAINT TRIGGER technician_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('schedule,roster', 'clientId');
CREATE CONSTRAINT TRIGGER recurring_series_portal_changed AFTER INSERT OR UPDATE OR DELETE ON recurring_series
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('schedule', 'clientId');
CREATE CONSTRAINT TRIGGER portal_api_daily_proposal_portal_changed AFTER INSERT OR UPDATE OR DELETE ON portal_api_daily_proposal
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('overnight', 'clientId');
-- A run is written every 30 seconds while it works (its heartbeat and the request it is on); only a new run, a change of
-- status and a removed run change what a page shows.
CREATE CONSTRAINT TRIGGER portal_overnight_run_portal_changed AFTER INSERT OR DELETE ON portal_overnight_run
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('overnight', 'clientId');
CREATE CONSTRAINT TRIGGER portal_overnight_run_status_portal_changed AFTER UPDATE ON portal_overnight_run
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((OLD.status, OLD."clientId") IS DISTINCT FROM (NEW.status, NEW."clientId"))
  EXECUTE FUNCTION portal_row_changed('overnight', 'clientId');
CREATE CONSTRAINT TRIGGER dealership_portal_changed AFTER INSERT OR UPDATE OR DELETE ON dealership
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('branches', 'clientId');
CREATE CONSTRAINT TRIGGER client_solver_settings_portal_changed AFTER INSERT OR UPDATE OR DELETE ON client_solver_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('settings', 'clientId');
CREATE CONSTRAINT TRIGGER client_overnight_time_portal_changed AFTER INSERT OR UPDATE OR DELETE ON client_overnight_time
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('settings', 'clientId');
CREATE CONSTRAINT TRIGGER client_lunch_rule_portal_changed AFTER INSERT OR UPDATE OR DELETE ON client_lunch_rule
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('settings', 'clientId');
CREATE CONSTRAINT TRIGGER service_catalog_portal_changed AFTER INSERT OR UPDATE OR DELETE ON service_catalog
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('reason_codes', 'clientId');
CREATE CONSTRAINT TRIGGER account_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('accounts', 'clientId');

-- Rows that belong to a technician.
CREATE CONSTRAINT TRIGGER technician_day_change_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_day_change
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('schedule', 'technicianId', 'SELECT "clientId" FROM {s}.technician WHERE id = $1');
CREATE CONSTRAINT TRIGGER technician_photo_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_photo
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('roster', 'technicianId', 'SELECT "clientId" FROM {s}.technician WHERE id = $1');
CREATE CONSTRAINT TRIGGER technician_qualification_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_qualification
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('roster', 'technicianId', 'SELECT "clientId" FROM {s}.technician WHERE id = $1');
CREATE CONSTRAINT TRIGGER technician_depot_assignment_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_depot_assignment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('roster', 'technicianId', 'SELECT "clientId" FROM {s}.technician WHERE id = $1');
CREATE CONSTRAINT TRIGGER technician_availability_version_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_availability_version
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('roster', 'technicianId', 'SELECT "clientId" FROM {s}.technician WHERE id = $1');
CREATE CONSTRAINT TRIGGER technician_shift_override_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_shift_override
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('roster', 'technicianId', 'SELECT "clientId" FROM {s}.technician WHERE id = $1');
CREATE CONSTRAINT TRIGGER time_off_request_portal_changed AFTER INSERT OR UPDATE OR DELETE ON time_off_request
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('time_off', 'technicianId', 'SELECT "clientId" FROM {s}.technician WHERE id = $1');

-- Rows further down. When a parent goes in the same transaction its children's client is no longer found, and the
-- parent's own trigger, whose topics the pages showing the children also follow, tells the client instead.
CREATE CONSTRAINT TRIGGER technician_availability_day_portal_changed AFTER INSERT OR UPDATE OR DELETE ON technician_availability_day
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('roster', 'versionId',
    'SELECT t."clientId" FROM {s}.technician_availability_version v JOIN {s}.technician t ON t.id = v."technicianId" WHERE v.id = $1');
CREATE CONSTRAINT TRIGGER time_off_interval_portal_changed AFTER INSERT OR UPDATE OR DELETE ON time_off_interval
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('time_off', 'requestId',
    'SELECT t."clientId" FROM {s}.time_off_request r JOIN {s}.technician t ON t.id = r."technicianId" WHERE r.id = $1');
CREATE CONSTRAINT TRIGGER time_off_report_portal_changed AFTER INSERT OR UPDATE OR DELETE ON time_off_report
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('time_off', 'requestId',
    'SELECT t."clientId" FROM {s}.time_off_request r JOIN {s}.technician t ON t.id = r."technicianId" WHERE r.id = $1');
CREATE CONSTRAINT TRIGGER job_portal_changed AFTER INSERT OR UPDATE OR DELETE ON job
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('schedule', 'customerId', 'SELECT "clientId" FROM {s}.customer WHERE id = $1');
CREATE CONSTRAINT TRIGGER portal_overnight_day_portal_changed AFTER INSERT OR UPDATE OR DELETE ON portal_overnight_day
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  -- The run's id is a uuid; the key arrives as text, so the lookup casts it back.
  EXECUTE FUNCTION portal_row_changed('overnight', 'runId', 'SELECT "clientId" FROM {s}.portal_overnight_run WHERE id = $1::uuid');
CREATE CONSTRAINT TRIGGER depot_portal_changed AFTER INSERT OR UPDATE OR DELETE ON depot
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('branches', 'dealershipId', 'SELECT "clientId" FROM {s}.dealership WHERE id = $1');
CREATE CONSTRAINT TRIGGER depot_endpoint_policy_portal_changed AFTER INSERT OR UPDATE OR DELETE ON depot_endpoint_policy
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('branches', 'depotId',
    'SELECT d."clientId" FROM {s}.depot p JOIN {s}.dealership d ON d.id = p."dealershipId" WHERE p.id = $1');
