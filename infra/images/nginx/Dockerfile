# The stacks' proxy: the pinned nginx with its distribution's fixes.
FROM nginx:1.31.11-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
RUN apk upgrade --no-cache
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-scheduler-nginx
