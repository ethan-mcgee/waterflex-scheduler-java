-- A technician is qualified for whole reason code groups: every code of a client whose code starts with the same
-- character (R01 and R11 are group R). A technician holding part of a group is given the rest of it, so no
-- qualification is taken away. Rerunning adds nothing.
INSERT INTO "technician_qualification" ("technicianId", "serviceId")
SELECT DISTINCT held."technicianId", member."id"
FROM "technician_qualification" held
JOIN "service_catalog" service ON service."id" = held."serviceId"
JOIN "service_catalog" member ON member."clientId" = service."clientId"
  AND upper(left(btrim(member."code"), 1)) = upper(left(btrim(service."code"), 1))
ON CONFLICT DO NOTHING;
