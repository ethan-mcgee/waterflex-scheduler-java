-- Outstanding and Archive: what was done on a visit, recorded by the office after its time has passed. A review is saved
-- as a draft between its steps; finalizing it moves its job from SCHEDULED to COMPLETED, which puts it in the archive.

-- What a visit ended in, as reason codes are what it was for. Each client has its own.
CREATE TABLE "result_code" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "result_code_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "result_code_clientId_code_key" ON "result_code"("clientId", "code");
ALTER TABLE "result_code" ADD CONSTRAINT "result_code_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE TRIGGER result_code_client_unchanged BEFORE UPDATE OF "clientId" ON "result_code" FOR EACH ROW EXECUTE FUNCTION client_unchanged();

-- One review per job. The actual times are minutes of the visit's day, null when nobody gave them; the planned times are
-- never copied here. "version" lets a save over a newer change be refused.
CREATE TABLE "work_order_review" (
  "jobId" TEXT NOT NULL,
  "startMin" INTEGER,
  "endMin" INTEGER,
  "notes" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finalizedAt" TIMESTAMPTZ(6),
  "finalizedBy" TEXT,
  CONSTRAINT "work_order_review_pkey" PRIMARY KEY ("jobId"),
  CONSTRAINT "work_order_review_version" CHECK ("version" > 0),
  CONSTRAINT "work_order_review_times" CHECK (("startMin" IS NULL AND "endMin" IS NULL)
    OR ("startMin" IS NOT NULL AND "endMin" IS NOT NULL AND "startMin" >= 0 AND "startMin" < "endMin" AND "endMin" <= 1440)),
  CONSTRAINT "work_order_review_finalized" CHECK (("finalizedAt" IS NULL) = ("finalizedBy" IS NULL))
);
ALTER TABLE "work_order_review" ADD CONSTRAINT "work_order_review_jobId_fkey"
  FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "work_order_result" (
  "jobId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "resultCodeId" TEXT NOT NULL,
  CONSTRAINT "work_order_result_pkey" PRIMARY KEY ("jobId", "position"),
  CONSTRAINT "work_order_result_position" CHECK ("position" BETWEEN 1 AND 3)
);
CREATE UNIQUE INDEX "work_order_result_jobId_resultCodeId_key" ON "work_order_result"("jobId", "resultCodeId");
ALTER TABLE "work_order_result" ADD CONSTRAINT "work_order_result_jobId_fkey"
  FOREIGN KEY ("jobId") REFERENCES "work_order_review"("jobId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "work_order_result" ADD CONSTRAINT "work_order_result_resultCodeId_fkey"
  FOREIGN KEY ("resultCodeId") REFERENCES "result_code"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- What was serviced or installed. "equipmentId" is the customer's own record it was picked from; the description stays
-- when an import removes that record. The customer's record itself is WaterFlex's and is not changed by a review.
CREATE TABLE "work_order_equipment" (
  "jobId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "equipmentId" TEXT,
  "description" TEXT NOT NULL,
  "condition" TEXT,
  "purchaseDate" DATE,
  "price" NUMERIC(12,2),
  "warranty" TEXT,
  "vendorInvoiceNumber" TEXT,
  CONSTRAINT "work_order_equipment_pkey" PRIMARY KEY ("jobId", "position"),
  CONSTRAINT "work_order_equipment_position" CHECK ("position" > 0),
  CONSTRAINT "work_order_equipment_price" CHECK ("price" IS NULL OR "price" >= 0)
);
ALTER TABLE "work_order_equipment" ADD CONSTRAINT "work_order_equipment_jobId_fkey"
  FOREIGN KEY ("jobId") REFERENCES "work_order_review"("jobId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "work_order_equipment" ADD CONSTRAINT "work_order_equipment_equipmentId_fkey"
  FOREIGN KEY ("equipmentId") REFERENCES "equipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Parts and charges. "tax" is null when it is not known, as on a delivery, never zero.
CREATE TABLE "work_order_charge" (
  "jobId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "productId" TEXT,
  "description" TEXT NOT NULL,
  "quantity" NUMERIC(12,2) NOT NULL,
  "unitPrice" NUMERIC(12,4) NOT NULL,
  "extendedPrice" NUMERIC(12,2) NOT NULL,
  "tax" NUMERIC(12,2),
  CONSTRAINT "work_order_charge_pkey" PRIMARY KEY ("jobId", "position"),
  CONSTRAINT "work_order_charge_position" CHECK ("position" > 0)
);
ALTER TABLE "work_order_charge" ADD CONSTRAINT "work_order_charge_jobId_fkey"
  FOREIGN KEY ("jobId") REFERENCES "work_order_review"("jobId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "work_order_charge" ADD CONSTRAINT "work_order_charge_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A review names only its own client's result codes and products, and only its own customer's equipment.
CREATE FUNCTION work_order_result_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "clientId" FROM result_code WHERE id = NEW."resultCodeId") IS DISTINCT FROM
     (SELECT c."clientId" FROM job j JOIN customer c ON c.id = j."customerId" WHERE j.id = NEW."jobId") THEN
    RAISE EXCEPTION 'A work order can only use a result code of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_order_result_same_client BEFORE INSERT OR UPDATE ON "work_order_result"
  FOR EACH ROW EXECUTE FUNCTION work_order_result_same_client();

CREATE FUNCTION work_order_equipment_same_customer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."equipmentId" IS NOT NULL AND (SELECT "accountId" FROM equipment WHERE id = NEW."equipmentId") IS DISTINCT FROM
     (SELECT c."accountId" FROM job j JOIN customer c ON c.id = j."customerId" WHERE j.id = NEW."jobId") THEN
    RAISE EXCEPTION 'A work order can only name equipment of its own customer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_order_equipment_same_customer BEFORE INSERT OR UPDATE ON "work_order_equipment"
  FOR EACH ROW EXECUTE FUNCTION work_order_equipment_same_customer();

CREATE FUNCTION work_order_charge_same_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."productId" IS NOT NULL AND (SELECT "clientId" FROM product WHERE id = NEW."productId") IS DISTINCT FROM
     (SELECT c."clientId" FROM job j JOIN customer c ON c.id = j."customerId" WHERE j.id = NEW."jobId") THEN
    RAISE EXCEPTION 'A work order can only charge for a product of its own client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_order_charge_same_client BEFORE INSERT OR UPDATE ON "work_order_charge"
  FOR EACH ROW EXECUTE FUNCTION work_order_charge_same_client();

-- Open pages follow these (see 20261222120000_portal_live_version): the catalog on "reason_codes", a review on
-- "customers". Finalizing also changes the job, whose own trigger tells "schedule".
CREATE CONSTRAINT TRIGGER result_code_portal_changed AFTER INSERT OR UPDATE OR DELETE ON result_code
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('reason_codes', 'clientId');
CREATE CONSTRAINT TRIGGER work_order_review_portal_changed AFTER INSERT OR UPDATE OR DELETE ON work_order_review
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'jobId', 'SELECT c."clientId" FROM {s}.job j JOIN {s}.customer c ON c.id = j."customerId" WHERE j.id = $1');
CREATE CONSTRAINT TRIGGER work_order_result_portal_changed AFTER INSERT OR UPDATE OR DELETE ON work_order_result
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'jobId', 'SELECT c."clientId" FROM {s}.job j JOIN {s}.customer c ON c.id = j."customerId" WHERE j.id = $1');
CREATE CONSTRAINT TRIGGER work_order_equipment_portal_changed AFTER INSERT OR UPDATE OR DELETE ON work_order_equipment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'jobId', 'SELECT c."clientId" FROM {s}.job j JOIN {s}.customer c ON c.id = j."customerId" WHERE j.id = $1');
CREATE CONSTRAINT TRIGGER work_order_charge_portal_changed AFTER INSERT OR UPDATE OR DELETE ON work_order_charge
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION portal_row_changed('customers', 'jobId', 'SELECT c."clientId" FROM {s}.job j JOIN {s}.customer c ON c.id = j."customerId" WHERE j.id = $1');
