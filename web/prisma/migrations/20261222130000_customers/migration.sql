-- The Customers section: what the portal itself keeps about a WaterFlex account (a remark, corrected contact details,
-- tasks and an activity log), and a number people can say for every work order.
--
-- WaterFlex's own account fields stay in "account", which each import overwrites. A phone or email corrected here is
-- kept beside the imported one and wins over it, so an import never undoes a correction.

-- Work orders are numbered from 10001 as they are taken in, across all clients. The ones already taken in are numbered by
-- this migration, in no particular order. A column default, not an update, so no trigger fires for the existing rows.
CREATE SEQUENCE "job_orderNumber_seq" AS INTEGER START WITH 10001;
ALTER TABLE "job" ADD COLUMN "orderNumber" INTEGER NOT NULL DEFAULT nextval('"job_orderNumber_seq"');
ALTER SEQUENCE "job_orderNumber_seq" OWNED BY "job"."orderNumber";
CREATE UNIQUE INDEX "job_orderNumber_key" ON "job"("orderNumber");

CREATE TABLE "account_profile" (
  "accountId" TEXT NOT NULL,
  "remark" TEXT,
  "phone" TEXT,
  "email" TEXT,
  "textOptOut" BOOLEAN NOT NULL DEFAULT false,
  "emailOptOut" BOOLEAN NOT NULL DEFAULT false,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "account_profile_pkey" PRIMARY KEY ("accountId"),
  CONSTRAINT "account_profile_version" CHECK ("version" > 0)
);
ALTER TABLE "account_profile" ADD CONSTRAINT "account_profile_accountId_fkey"
  FOREIGN KEY ("accountId") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "account_activity" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  "callerName" TEXT,
  "description" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "account_activity_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "account_activity_account" ON "account_activity"("accountId", "occurredAt");
ALTER TABLE "account_activity" ADD CONSTRAINT "account_activity_accountId_fkey"
  FOREIGN KEY ("accountId") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "account_task" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "assignee" TEXT,
  "dueDate" DATE NOT NULL,
  "subject" TEXT NOT NULL,
  "description" TEXT,
  "repeatUnit" "RecurrenceUnit",
  "repeatCount" INTEGER,
  "activityId" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMPTZ(6),
  "completedBy" TEXT,
  CONSTRAINT "account_task_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "account_task_repeat" CHECK (("repeatUnit" IS NULL AND "repeatCount" IS NULL)
    OR ("repeatUnit" = 'WEEK' AND "repeatCount" IS NOT NULL AND "repeatCount" BETWEEN 1 AND 52)
    OR ("repeatUnit" = 'MONTH' AND "repeatCount" IS NOT NULL AND "repeatCount" BETWEEN 1 AND 24)),
  CONSTRAINT "account_task_completed" CHECK (("completedAt" IS NULL) = ("completedBy" IS NULL))
);
CREATE INDEX "account_task_account" ON "account_task"("accountId", "dueDate");
ALTER TABLE "account_task" ADD CONSTRAINT "account_task_accountId_fkey"
  FOREIGN KEY ("accountId") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "account_task" ADD CONSTRAINT "account_task_activityId_fkey"
  FOREIGN KEY ("activityId") REFERENCES "account_activity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Open customer pages follow these tables on the topic "customers" (see 20261222120000_portal_live_version).
CREATE CONSTRAINT TRIGGER account_profile_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_profile
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'accountId', 'SELECT "clientId" FROM {s}.account WHERE id = $1');
CREATE CONSTRAINT TRIGGER account_activity_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_activity
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'accountId', 'SELECT "clientId" FROM {s}.account WHERE id = $1');
CREATE CONSTRAINT TRIGGER account_task_portal_changed AFTER INSERT OR UPDATE OR DELETE ON account_task
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'accountId', 'SELECT "clientId" FROM {s}.account WHERE id = $1');
