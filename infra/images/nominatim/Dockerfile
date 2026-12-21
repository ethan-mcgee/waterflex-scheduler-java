# Address lookup: the pinned Nominatim with its distribution's fixes, its PostgreSQL's minor release among them.
FROM mediagis/nominatim:5.3@sha256:168c30e20fbba0c2e8199fca7a8aa2640e8cc1a62f8b05b1958897796fdb38f1
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -o Dpkg::Options::=--force-confold upgrade -y && rm -rf /var/lib/apt/lists/*
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-scheduler-nominatim
