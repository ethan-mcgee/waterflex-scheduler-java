-- Recurring outreach: telling customers that a recurring visit is due, and what came of it. A cycle is one due date of a
-- series. Its row is made when something first happens for it, so a due visit without one was not contacted yet. Where a
-- cycle stands is worked out from these rows and its work order (lib/outreachCore.ts), never stored.

-- The due date last skipped. The next one is at least an interval after it; null for a series that never skipped.
ALTER TABLE "recurring_series" ADD COLUMN "skippedDue" DATE;

CREATE TABLE "outreach_cycle" (
  "id" TEXT NOT NULL,
  "seriesId" TEXT NOT NULL,
  "dueDate" DATE NOT NULL,
  "jobId" TEXT,
  "remindEveryDays" INTEGER,
  "remindMost" INTEGER,
  "remindersStoppedAt" TIMESTAMPTZ(6),
  "outcome" TEXT,
  "reason" TEXT,
  "note" TEXT,
  "closedBy" TEXT,
  "closedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outreach_cycle_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outreach_cycle_reminders" CHECK (("remindEveryDays" IS NULL AND "remindMost" IS NULL AND "remindersStoppedAt" IS NULL)
    OR ("remindEveryDays" IS NOT NULL AND "remindMost" IS NOT NULL AND "remindEveryDays" BETWEEN 1 AND 30 AND "remindMost" BETWEEN 1 AND 10)),
  CONSTRAINT "outreach_cycle_outcome" CHECK (("outcome" IS NULL AND "reason" IS NULL AND "note" IS NULL AND "closedBy" IS NULL AND "closedAt" IS NULL)
    OR ("outcome" IS NOT NULL AND "outcome" IN ('SKIPPED', 'ENDED') AND "reason" IS NOT NULL AND "closedBy" IS NOT NULL AND "closedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "outreach_cycle_seriesId_dueDate_key" ON "outreach_cycle"("seriesId", "dueDate");
CREATE INDEX "outreach_cycle_job" ON "outreach_cycle"("jobId");
ALTER TABLE "outreach_cycle" ADD CONSTRAINT "outreach_cycle_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "recurring_series"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "outreach_cycle" ADD CONSTRAINT "outreach_cycle_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One text or email of a notice. NOT_SENT is a notice recorded while sending was off: nobody was contacted, and it is
-- never sent later.
CREATE TABLE "outreach_message" (
  "id" TEXT NOT NULL,
  "cycleId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "subject" TEXT,
  "body" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "problem" TEXT,
  "scheduledFor" TIMESTAMPTZ(6),
  "sentAt" TIMESTAMPTZ(6),
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outreach_message_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outreach_message_number" CHECK ("number" > 0),
  CONSTRAINT "outreach_message_channel" CHECK (("channel" = 'TEXT' AND "subject" IS NULL) OR ("channel" = 'EMAIL' AND "subject" IS NOT NULL)),
  CONSTRAINT "outreach_message_status" CHECK ("status" IN ('NOT_SENT', 'SCHEDULED', 'SENT', 'DELIVERED', 'FAILED', 'CANCELLED')),
  CONSTRAINT "outreach_message_sent" CHECK (("status" IN ('SENT', 'DELIVERED', 'FAILED')) = ("sentAt" IS NOT NULL)),
  CONSTRAINT "outreach_message_problem" CHECK (("status" = 'FAILED') = ("problem" IS NOT NULL)),
  CONSTRAINT "outreach_message_scheduled" CHECK ("status" <> 'SCHEDULED' OR "scheduledFor" IS NOT NULL)
);
CREATE UNIQUE INDEX "outreach_message_cycleId_number_channel_key" ON "outreach_message"("cycleId", "number", "channel");
ALTER TABLE "outreach_message" ADD CONSTRAINT "outreach_message_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "outreach_cycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What staff did for a cycle: a call and how it went, a work order taken in, reminders stopped.
CREATE TABLE "outreach_event" (
  "id" TEXT NOT NULL,
  "cycleId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "outcome" TEXT,
  "note" TEXT,
  "orderNumber" INTEGER,
  "createdBy" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outreach_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outreach_event_kind" CHECK ("kind" IN ('CALL', 'BOOKED', 'REMINDERS_STOPPED')),
  CONSTRAINT "outreach_event_call" CHECK (("kind" = 'CALL') = ("outcome" IS NOT NULL) AND ("outcome" IS NULL OR "outcome" IN ('SPOKE', 'MESSAGE', 'NO_ANSWER'))),
  CONSTRAINT "outreach_event_order" CHECK (("kind" = 'BOOKED') = ("orderNumber" IS NOT NULL)),
  CONSTRAINT "outreach_event_author" CHECK ("kind" = 'BOOKED' OR "createdBy" IS NOT NULL)
);
CREATE INDEX "outreach_event_cycle" ON "outreach_event"("cycleId", "createdAt");
ALTER TABLE "outreach_event" ADD CONSTRAINT "outreach_event_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "outreach_cycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What a service's notices say, when the client changed it. A service without a row uses the standard message.
CREATE TABLE "message_template" (
  "serviceId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "textBody" TEXT NOT NULL,
  "emailSubject" TEXT NOT NULL,
  "emailBody" TEXT NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "message_template_pkey" PRIMARY KEY ("serviceId")
);
CREATE INDEX "message_template_client" ON "message_template"("clientId");
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "service_catalog"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_template" ADD CONSTRAINT "message_template_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A cycle's work order and a service's message stay within one client.
CREATE FUNCTION outreach_cycle_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."jobId" IS NOT NULL AND (SELECT c."clientId" FROM job j JOIN customer c ON c.id = j."customerId" WHERE j.id = NEW."jobId")
    IS DISTINCT FROM (SELECT "clientId" FROM recurring_series WHERE id = NEW."seriesId") THEN
    RAISE EXCEPTION 'An outreach cycle can only have a work order of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outreach_cycle_same_client BEFORE INSERT OR UPDATE OF "jobId", "seriesId" ON "outreach_cycle" FOR EACH ROW EXECUTE FUNCTION outreach_cycle_same_client();

CREATE FUNCTION message_template_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF reason_code_client(NEW."serviceId") IS DISTINCT FROM NEW."clientId" THEN
    RAISE EXCEPTION 'A message template can only be for a reason code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_template_same_client BEFORE INSERT OR UPDATE OF "serviceId", "clientId" ON "message_template" FOR EACH ROW EXECUTE FUNCTION message_template_same_client();

-- Open pages follow all of it. A reservation was not announced before: the recurring pages show it, so it is now.
CREATE CONSTRAINT TRIGGER outreach_cycle_portal_changed AFTER INSERT OR UPDATE OR DELETE ON outreach_cycle
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('outreach', 'seriesId', 'SELECT "clientId" FROM {s}.recurring_series WHERE id = $1');
CREATE CONSTRAINT TRIGGER outreach_message_portal_changed AFTER INSERT OR UPDATE OR DELETE ON outreach_message
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('outreach', 'cycleId',
    'SELECT s."clientId" FROM {s}.outreach_cycle c JOIN {s}.recurring_series s ON s.id = c."seriesId" WHERE c.id = $1');
CREATE CONSTRAINT TRIGGER outreach_event_portal_changed AFTER INSERT OR UPDATE OR DELETE ON outreach_event
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('outreach', 'cycleId',
    'SELECT s."clientId" FROM {s}.outreach_cycle c JOIN {s}.recurring_series s ON s.id = c."seriesId" WHERE c.id = $1');
CREATE CONSTRAINT TRIGGER message_template_portal_changed AFTER INSERT OR UPDATE OR DELETE ON message_template
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('outreach', 'clientId');
CREATE CONSTRAINT TRIGGER reservation_portal_changed AFTER INSERT OR UPDATE OR DELETE ON reservation
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('outreach', 'seriesId', 'SELECT "clientId" FROM {s}.recurring_series WHERE id = $1');
