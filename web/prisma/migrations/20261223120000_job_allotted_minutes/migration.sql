-- The time allotted as staff read and type it. "durationMin" is what the scheduler plans with: from now on always these
-- minutes plus the reason codes' buffer, also when the dispatcher typed them. No job's "durationMin" changes here, so
-- what is booked or waiting keeps its length.
ALTER TABLE job ADD COLUMN "allottedMin" INTEGER,
  ADD CONSTRAINT job_allotted_minutes CHECK ("allottedMin" IS NULL OR "allottedMin" BETWEEN 1 AND 720);

-- Minutes a dispatcher typed were planned as typed, without a buffer.
UPDATE job SET "allottedMin" = "durationMin" WHERE "durationOverridden";

-- A job that follows its codes was allotted their minutes. It is only written where today's codes still give the time the
-- job was planned with (rounded half up, as it was then); for the others it is not known, and stays null. A job from before
-- suggestions were kept has none to compare, and is told by its planned time alone.
UPDATE job SET "allottedMin" = codes.minutes
FROM (
  SELECT item.job, sum(service."estDurationMin") AS minutes, sum(service."estDurationMin" * (1 + service."bufferPct")) AS planned
  FROM (SELECT id AS job, "serviceId" AS code FROM job UNION ALL SELECT "jobId", "reasonCodeId" FROM job_reason_code) item
  JOIN service_catalog service ON service.id = item.code
  GROUP BY item.job
) codes
WHERE codes.job = job.id AND NOT job."durationOverridden" AND (job."suggestedDurationMin" IS NULL OR job."suggestedDurationMin" = job."durationMin")
  AND floor(codes.planned + 0.5) = job."durationMin" AND codes.minutes BETWEEN 1 AND 720;
