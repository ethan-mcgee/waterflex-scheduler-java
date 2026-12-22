-- Deliveries added in the portal, and a work order's ticket showing what the customer owes.
-- A portal delivery has the source PORTAL and a number of its own (P1001 and up), so an import never touches it.
CREATE SEQUENCE "delivery_portal_number" START 1001;
ALTER TABLE "delivery" ADD COLUMN "serviceNumber" TEXT, ADD COLUMN "skipsDate" DATE, ADD COLUMN "requestId" TEXT;
CREATE UNIQUE INDEX "delivery_requestId_key" ON "delivery"("requestId");

-- Null: the work order did not say.
ALTER TABLE "job" ADD COLUMN "showBalance" BOOLEAN;
