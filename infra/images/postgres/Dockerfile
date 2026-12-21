# The stacks' databases: the pinned Postgres with its distribution's fixes.
FROM postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
RUN apk upgrade --no-cache
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-scheduler-postgres
