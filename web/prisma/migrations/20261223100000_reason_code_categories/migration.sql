-- Reason code categories: what a client sorts its reason codes into. A category gives its codes their color everywhere in
-- the portal and is the unit a technician is qualified for. Until now both came from the first character of the code, so
-- each client starts with one category for each first character it uses, with the color that character had, and no color
-- or qualification changes here. The scheduler never read the first character and is not affected.
CREATE TABLE "reason_code_category" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reason_code_category_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reason_code_category_name" CHECK ("name" = btrim("name") AND "name" <> ''),
    CONSTRAINT "reason_code_category_color" CHECK ("color" IN ('blue', 'teal', 'amber', 'violet', 'rose', 'indigo', 'green', 'orange', 'cyan', 'slate'))
);
-- Two categories of one client cannot be told apart by capitals alone.
CREATE UNIQUE INDEX "reason_code_category_client_name" ON "reason_code_category"("clientId", lower("name"));
CREATE UNIQUE INDEX "reason_code_category_clientId_id_key" ON "reason_code_category"("clientId", "id");
ALTER TABLE "reason_code_category" ADD CONSTRAINT "reason_code_category_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A code without a category is uncategorized: gray, and qualified on its own. The key holds the client too, so a code
-- cannot be put in another client's category, and a category that still has codes cannot be deleted.
ALTER TABLE "service_catalog" ADD COLUMN "categoryId" TEXT;
CREATE INDEX "service_catalog_clientId_categoryId_idx" ON "service_catalog"("clientId", "categoryId");
ALTER TABLE "service_catalog" ADD CONSTRAINT "service_catalog_clientId_categoryId_fkey" FOREIGN KEY ("clientId", "categoryId") REFERENCES "reason_code_category"("clientId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- One category for each client's first characters, in their order, which is the order they took their colors in. It is named
-- by what its codes' labels share before " - " ("RO - Leak" and "RO - Install" give "RO"), or else by the character. A
-- name two characters share is told apart by the character.
WITH coded AS (
  SELECT "id", "clientId", upper(left(btrim("code"), 1)) AS letter,
         CASE WHEN position(' - ' in "name") > 0 THEN btrim(split_part("name", ' - ', 1)) ELSE '' END AS prefix
  FROM "service_catalog"
), letters AS (
  SELECT "clientId", letter, CASE WHEN count(DISTINCT prefix) = 1 AND min(prefix) <> '' THEN min(prefix) ELSE letter END AS name,
         row_number() OVER (PARTITION BY "clientId" ORDER BY letter COLLATE "C") - 1 AS place
  FROM coded GROUP BY "clientId", letter
), named AS (
  SELECT "clientId", letter, place,
         CASE WHEN count(*) OVER (PARTITION BY "clientId", lower(name)) > 1 THEN name || ' (' || letter || ')' ELSE name END AS name
  FROM letters
)
INSERT INTO "reason_code_category" ("id", "clientId", "name", "color", "sortOrder", "updatedAt")
SELECT gen_random_uuid()::text, "clientId", name,
       (ARRAY['blue', 'teal', 'amber', 'violet', 'rose', 'indigo', 'green', 'orange', 'cyan', 'slate'])[place % 10 + 1], place, CURRENT_TIMESTAMP
FROM named;

-- The letters rank as they did above, so a category's place finds its letter again.
WITH letters AS (
  SELECT DISTINCT "clientId", upper(left(btrim("code"), 1)) AS letter FROM "service_catalog"
), placed AS (
  SELECT "clientId", letter, row_number() OVER (PARTITION BY "clientId" ORDER BY letter COLLATE "C") - 1 AS place FROM letters
)
UPDATE "service_catalog" s SET "categoryId" = c."id"
FROM placed p JOIN "reason_code_category" c ON c."clientId" = p."clientId" AND c."sortOrder" = p.place
WHERE s."clientId" = p."clientId" AND upper(left(btrim(s."code"), 1)) = p.letter;

CREATE CONSTRAINT TRIGGER reason_code_category_portal_changed AFTER INSERT OR UPDATE OR DELETE ON reason_code_category
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('reason_codes', 'clientId');
