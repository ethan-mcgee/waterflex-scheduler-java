-- A technician's profile photo: one square JPEG, cropped in the browser so the technician's head fits the avatar
-- circle. Its own table, so the technician row and every query that reads it stay free of image bytes. A photo is not
-- a scheduling fact, so no trigger stamps factsChangedAt when it changes.
CREATE TABLE technician_photo (
  "technicianId" TEXT PRIMARY KEY REFERENCES technician(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "contentType" TEXT NOT NULL CONSTRAINT technician_photo_content_type CHECK ("contentType" = 'image/jpeg'),
  bytes BYTEA NOT NULL CONSTRAINT technician_photo_size CHECK (octet_length(bytes) BETWEEN 1 AND 524288),
  "updatedAt" TIMESTAMP(3) NOT NULL
);
