-- When a dispatcher denied an improved daily proposal, so it stays on the board as decided and is never applied. Only a
-- daily proposal that improves the day and was neither applied nor refused can be denied.
ALTER TABLE "portal_api_daily_proposal" ADD COLUMN "deniedAt" TIMESTAMPTZ(6);
ALTER TABLE "portal_api_daily_proposal" ADD CONSTRAINT "portal_api_daily_proposal_denied_check"
  CHECK ("deniedAt" IS NULL OR (kind = 'DAILY' AND decision = 'IMPROVED' AND "receiptId" IS NULL AND "commitRefusal" IS NULL));
