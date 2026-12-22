-- Feedback sent from the Help Center. It is kept here for the client's own portal to list; nothing is sent anywhere.
CREATE TABLE "portal_feedback" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_feedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "portal_feedback_written" CHECK (btrim("name") <> '' AND btrim("message") <> '' AND btrim("email") <> '')
);
CREATE INDEX "portal_feedback_client" ON "portal_feedback"("clientId", "createdAt");
ALTER TABLE "portal_feedback" ADD CONSTRAINT "portal_feedback_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "client"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE CONSTRAINT TRIGGER portal_feedback_portal_changed AFTER INSERT OR UPDATE OR DELETE ON portal_feedback
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_row_changed('feedback', 'clientId');
