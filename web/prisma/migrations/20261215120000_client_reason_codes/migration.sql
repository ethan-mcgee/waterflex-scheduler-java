-- Reason codes belong to a client, like its dealerships, technicians and accounts: two clients may use the same code
-- for different work. Every existing code goes to the client 'default', which owned every row before clients existed.
-- "historyCount" is how often a code appears in the client's imported work order history; null when none was imported.
ALTER TABLE "service_catalog" ADD COLUMN "clientId" TEXT, ADD COLUMN "historyCount" INTEGER;
UPDATE "service_catalog" SET "clientId" = 'default';
-- A code is unique within its client, not across the portal; the copies below repeat codes under other clients.
DROP INDEX "service_catalog_code_key";
CREATE UNIQUE INDEX "service_catalog_clientId_code_key" ON "service_catalog"("clientId", "code");

-- A code another client already uses becomes that client's own copy, and that client's rows point to the copy, so no
-- client is left using another's code.
CREATE TEMPORARY TABLE "reason_code_copy" AS
WITH "used" AS (
  SELECT t."clientId", q."serviceId" AS "oldId" FROM "technician_qualification" q JOIN "technician" t ON t."id" = q."technicianId"
  UNION SELECT c."clientId", j."serviceId" FROM "job" j JOIN "customer" c ON c."id" = j."customerId"
  UNION SELECT c."clientId", r."reasonCodeId" FROM "job_reason_code" r JOIN "job" j ON j."id" = r."jobId" JOIN "customer" c ON c."id" = j."customerId"
  UNION SELECT s."clientId", s."serviceId" FROM "recurring_series" s
  UNION SELECT s."clientId", r."reasonCodeId" FROM "recurring_reason_code" r JOIN "recurring_series" s ON s."id" = r."seriesId"
)
SELECT "clientId", "oldId", 'c' || md5("clientId" || ':' || "oldId") AS "newId" FROM "used" WHERE "clientId" <> 'default';

INSERT INTO "service_catalog" ("id", "clientId", "code", "name", "description", "estDurationMin", "bufferPct", "active", "sortOrder", "createdAt", "updatedAt")
SELECT m."newId", m."clientId", s."code", s."name", s."description", s."estDurationMin", s."bufferPct", s."active", s."sortOrder", s."createdAt", s."updatedAt"
FROM "reason_code_copy" m JOIN "service_catalog" s ON s."id" = m."oldId";

UPDATE "technician_qualification" q SET "serviceId" = m."newId" FROM "technician" t, "reason_code_copy" m
  WHERE t."id" = q."technicianId" AND m."clientId" = t."clientId" AND m."oldId" = q."serviceId";
UPDATE "job" j SET "serviceId" = m."newId" FROM "customer" c, "reason_code_copy" m
  WHERE c."id" = j."customerId" AND m."clientId" = c."clientId" AND m."oldId" = j."serviceId";
UPDATE "job_reason_code" r SET "reasonCodeId" = m."newId" FROM "job" j, "customer" c, "reason_code_copy" m
  WHERE j."id" = r."jobId" AND c."id" = j."customerId" AND m."clientId" = c."clientId" AND m."oldId" = r."reasonCodeId";
UPDATE "recurring_series" s SET "serviceId" = m."newId" FROM "reason_code_copy" m
  WHERE m."clientId" = s."clientId" AND m."oldId" = s."serviceId";
UPDATE "recurring_reason_code" r SET "reasonCodeId" = m."newId" FROM "recurring_series" s, "reason_code_copy" m
  WHERE s."id" = r."seriesId" AND m."clientId" = s."clientId" AND m."oldId" = r."reasonCodeId";
DROP TABLE "reason_code_copy";

ALTER TABLE "service_catalog" ALTER COLUMN "clientId" SET NOT NULL;
ALTER TABLE "service_catalog" ADD CONSTRAINT "service_catalog_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "service_catalog" ADD CONSTRAINT "service_catalog_history_count" CHECK ("historyCount" IS NULL OR "historyCount" >= 0);

-- A code never changes client, and every row that names a code names one of its own client's: a technician's
-- qualification, a job's first code and its second and third, and a recurring series' codes.
CREATE TRIGGER service_catalog_client_unchanged BEFORE UPDATE OF "clientId" ON "service_catalog" FOR EACH ROW EXECUTE FUNCTION client_unchanged();

CREATE FUNCTION reason_code_client(code_id TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT "clientId" FROM "service_catalog" WHERE "id" = code_id
$$;

CREATE FUNCTION technician_qualification_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."serviceId") IS DISTINCT FROM (SELECT "clientId" FROM technician WHERE id = NEW."technicianId") THEN
    RAISE EXCEPTION 'A technician can only be qualified for a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER technician_qualification_same_client BEFORE INSERT OR UPDATE ON "technician_qualification"
  FOR EACH ROW EXECUTE FUNCTION technician_qualification_same_client();

CREATE FUNCTION job_reason_code_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."serviceId") IS DISTINCT FROM (SELECT "clientId" FROM customer WHERE id = NEW."customerId") THEN
    RAISE EXCEPTION 'A work order can only use a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_service_same_client BEFORE INSERT OR UPDATE OF "serviceId", "customerId" ON "job"
  FOR EACH ROW EXECUTE FUNCTION job_reason_code_same_client();

CREATE FUNCTION job_extra_reason_code_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."reasonCodeId") IS DISTINCT FROM
     (SELECT c."clientId" FROM job j JOIN customer c ON c.id = j."customerId" WHERE j.id = NEW."jobId") THEN
    RAISE EXCEPTION 'A work order can only use a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_reason_code_same_client BEFORE INSERT OR UPDATE ON "job_reason_code"
  FOR EACH ROW EXECUTE FUNCTION job_extra_reason_code_same_client();

CREATE FUNCTION recurring_series_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."serviceId") IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'A recurring series can only use a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recurring_series_same_client BEFORE INSERT OR UPDATE OF "serviceId", "clientId" ON "recurring_series"
  FOR EACH ROW EXECUTE FUNCTION recurring_series_same_client();

CREATE FUNCTION recurring_reason_code_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."reasonCodeId") IS DISTINCT FROM (SELECT "clientId" FROM recurring_series WHERE id = NEW."seriesId") THEN
    RAISE EXCEPTION 'A recurring series can only use a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recurring_reason_code_same_client BEFORE INSERT OR UPDATE ON "recurring_reason_code"
  FOR EACH ROW EXECUTE FUNCTION recurring_reason_code_same_client();
