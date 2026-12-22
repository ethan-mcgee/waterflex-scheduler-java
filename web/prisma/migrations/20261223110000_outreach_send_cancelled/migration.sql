-- The history keeps who called off a scheduled notice, as it keeps who stopped the reminders.
ALTER TABLE "outreach_event" DROP CONSTRAINT "outreach_event_kind",
  ADD CONSTRAINT "outreach_event_kind" CHECK ("kind" IN ('CALL', 'BOOKED', 'REMINDERS_STOPPED', 'SEND_CANCELLED'));
