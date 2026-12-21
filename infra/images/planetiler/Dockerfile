# Map tiles' builder: the pinned Planetiler with its distribution's fixes.
FROM ghcr.io/onthegomap/planetiler:0.11.2@sha256:8700aa6806247a3272fca820f99559ff3ec8b313bb54192edad9565c9880b3cc
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
# pebble is the Ubuntu base image's service manager, which nothing here starts.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* /usr/bin/pebble
# Planetiler 0.11.2 carries parquet-jackson 1.18.1, whose bundled Jackson has known vulnerabilities; the next patch release
# takes its place. Drop this once a Planetiler release brings it.
ADD --checksum=sha256:dc20428b547c6376ae7dfa20c30a62c326b7e4ed4915ba5370ae7d7b0859408d --chmod=644 \
  https://repo1.maven.org/maven2/org/apache/parquet/parquet-jackson/1.18.2/parquet-jackson-1.18.2.jar /app/libs/
RUN rm /app/libs/parquet-jackson-1.18.1.jar \
    && sed -i 's/parquet-jackson-1\.18\.1\.jar/parquet-jackson-1.18.2.jar/' /app/jib-classpath-file \
    && grep -q 'parquet-jackson-1\.18\.2\.jar' /app/jib-classpath-file
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-scheduler-planetiler
