-- A user may cancel an overnight run that is waiting or running. A run cancelled before a worker claimed it never
-- started, so CANCELLED is the one ended status that may have no start time.
ALTER TABLE portal_overnight_run DROP CONSTRAINT portal_overnight_run_status_check;
ALTER TABLE portal_overnight_run ADD CONSTRAINT portal_overnight_run_status_check
  CHECK (status IN ('QUEUED', 'RUNNING', 'FINISHED', 'ABANDONED', 'CANCELLED'));
ALTER TABLE portal_overnight_run DROP CONSTRAINT portal_overnight_run_check1;
ALTER TABLE portal_overnight_run ADD CONSTRAINT portal_overnight_run_check1
  CHECK (CASE status WHEN 'QUEUED' THEN "startedAt" IS NULL WHEN 'CANCELLED' THEN true ELSE "startedAt" IS NOT NULL END);

-- The scheduler request of the day a running run is calculating, so a cancel can cancel it there too. Set before the
-- day is sent and cleared when it is recorded; only a running run has one.
ALTER TABLE portal_overnight_run ADD COLUMN "currentRequestId" UUID;
ALTER TABLE portal_overnight_run ADD CONSTRAINT portal_overnight_run_current_request_check
  CHECK (status = 'RUNNING' OR "currentRequestId" IS NULL);

-- Each overnight worker process reports here every 30 seconds, whatever it is doing, so the portal can say when no
-- worker is running and a queued run would never start. Rows unseen for a day are removed by the workers.
CREATE TABLE portal_overnight_worker (
  id UUID PRIMARY KEY,
  "startedAt" TIMESTAMPTZ(6) NOT NULL,
  "seenAt" TIMESTAMPTZ(6) NOT NULL,
  CHECK ("seenAt" >= "startedAt")
);
CREATE INDEX portal_overnight_worker_seen ON portal_overnight_worker ("seenAt");
