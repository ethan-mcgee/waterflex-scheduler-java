-- Recurring templates: a service the client repeats, set up once and used for any customer's recurring series. A series
-- made from one keeps its own copy of every value, so booking and the demand page read the series alone.

CREATE TABLE "recurring_template" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "serviceId" TEXT NOT NULL,
  "workOrderType" TEXT NOT NULL,
  "durationMin" INTEGER,
  "customerRequest" TEXT,
  "callFirst" BOOLEAN NOT NULL,
  "showBalance" BOOLEAN NOT NULL,
  "intervalUnit" "RecurrenceUnit" NOT NULL,
  "intervalCount" INTEGER NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "source" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recurring_template_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recurring_template_duration" CHECK ("durationMin" IS NULL OR "durationMin" BETWEEN 1 AND 720),
  CONSTRAINT "recurring_template_interval" CHECK (("intervalUnit" = 'WEEK' AND "intervalCount" BETWEEN 1 AND 52)
    OR ("intervalUnit" = 'MONTH' AND "intervalCount" BETWEEN 1 AND 24))
);
CREATE UNIQUE INDEX "recurring_template_clientId_name_key" ON "recurring_template"("clientId", "name");
ALTER TABLE "recurring_template" ADD CONSTRAINT "recurring_template_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "recurring_template" ADD CONSTRAINT "recurring_template_serviceId_fkey"
  FOREIGN KEY ("serviceId") REFERENCES "service_catalog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER recurring_template_client_unchanged BEFORE UPDATE OF "clientId" ON "recurring_template" FOR EACH ROW EXECUTE FUNCTION client_unchanged();

-- A template's second and third reason codes, as recurring_reason_code holds a series'.
CREATE TABLE "recurring_template_code" (
  "templateId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "reasonCodeId" TEXT NOT NULL,
  CONSTRAINT "recurring_template_code_pkey" PRIMARY KEY ("templateId", "position"),
  CONSTRAINT "recurring_template_code_position" CHECK ("position" IN (2, 3))
);
CREATE UNIQUE INDEX "recurring_template_code_templateId_reasonCodeId_key" ON "recurring_template_code"("templateId", "reasonCodeId");
ALTER TABLE "recurring_template_code" ADD CONSTRAINT "recurring_template_code_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "recurring_template"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recurring_template_code" ADD CONSTRAINT "recurring_template_code_reasonCodeId_fkey"
  FOREIGN KEY ("reasonCodeId") REFERENCES "service_catalog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- What a series can now say beyond its codes and interval. All null for one that was imported: "durationMin" null follows
-- the codes' suggested time, and no end is a series that never ends. "visitsDone" counts the visits finalized since an end
-- after a number of visits was set. "ownFields" names the template's fields that were changed for this customer, which a
-- change to the template leaves alone.
ALTER TABLE "recurring_series"
  ADD COLUMN "templateId" TEXT,
  ADD COLUMN "ownFields" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "durationMin" INTEGER,
  ADD COLUMN "customerRequest" TEXT,
  ADD COLUMN "purchaseOrder" TEXT,
  ADD COLUMN "callFirst" BOOLEAN,
  ADD COLUMN "showBalance" BOOLEAN,
  ADD COLUMN "endDate" DATE,
  ADD COLUMN "endAfterVisits" INTEGER,
  ADD COLUMN "visitsDone" INTEGER,
  ADD COLUMN "preferredTechnicianId" TEXT,
  ADD COLUMN "preferredTime" TEXT,
  ADD CONSTRAINT "recurring_series_duration" CHECK ("durationMin" IS NULL OR "durationMin" BETWEEN 1 AND 720),
  ADD CONSTRAINT "recurring_series_one_end" CHECK ("endDate" IS NULL OR "endAfterVisits" IS NULL),
  ADD CONSTRAINT "recurring_series_visits" CHECK (("endAfterVisits" IS NULL AND "visitsDone" IS NULL)
    OR ("endAfterVisits" IS NOT NULL AND "visitsDone" IS NOT NULL AND "endAfterVisits" > 0 AND "visitsDone" >= 0)),
  ADD CONSTRAINT "recurring_series_preferred_time" CHECK ("preferredTime" IS NULL OR "preferredTime" IN ('MORNING', 'AFTERNOON')),
  ADD CONSTRAINT "recurring_series_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "recurring_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "recurring_series_preferredTechnicianId_fkey" FOREIGN KEY ("preferredTechnicianId") REFERENCES "technician"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "recurring_series_template" ON "recurring_series"("templateId");

-- A template and a series name only what is their own client's.
CREATE FUNCTION recurring_template_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."serviceId") IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'A recurring template can only use a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recurring_template_same_client BEFORE INSERT OR UPDATE OF "serviceId", "clientId" ON "recurring_template"
  FOR EACH ROW EXECUTE FUNCTION recurring_template_same_client();

CREATE FUNCTION recurring_template_code_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."reasonCodeId") IS DISTINCT FROM (SELECT "clientId" FROM recurring_template WHERE id = NEW."templateId") THEN
    RAISE EXCEPTION 'A recurring template can only use a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recurring_template_code_same_client BEFORE INSERT OR UPDATE ON "recurring_template_code"
  FOR EACH ROW EXECUTE FUNCTION recurring_template_code_same_client();

CREATE FUNCTION recurring_series_choices_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."templateId" IS NOT NULL AND (SELECT "clientId" FROM recurring_template WHERE id = NEW."templateId") IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'A recurring series can only use a template of its own client' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."preferredTechnicianId" IS NOT NULL AND (SELECT "clientId" FROM technician WHERE id = NEW."preferredTechnicianId") IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'A recurring series can only prefer a technician of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recurring_series_choices_same_client BEFORE INSERT OR UPDATE OF "templateId", "preferredTechnicianId", "clientId" ON "recurring_series"
  FOR EACH ROW EXECUTE FUNCTION recurring_series_choices_same_client();

-- Open pages follow the templates on a topic of their own, "outreach", so the Schedule is not woken by them. A series
-- changed by one still tells "schedule", as before.
CREATE CONSTRAINT TRIGGER recurring_template_portal_changed AFTER INSERT OR UPDATE OR DELETE ON recurring_template
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('outreach', 'clientId');
CREATE CONSTRAINT TRIGGER recurring_template_code_portal_changed AFTER INSERT OR UPDATE OR DELETE ON recurring_template_code
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('outreach', 'templateId', 'SELECT "clientId" FROM {s}.recurring_template WHERE id = $1');
