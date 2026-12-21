# The sandbox's fixture router: Node with its distribution's fixes and without npm, whose own packages carry
# vulnerabilities; the router is one file with no packages.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-sandbox-node
