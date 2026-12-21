FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
# pebble is the Ubuntu base image's service manager, which nothing here starts.
RUN apt-get update && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends ca-certificates curl osmium-tool coreutils python3 \
    && rm -rf /var/lib/apt/lists/* /usr/bin/pebble
COPY prepare.sh /usr/local/bin/prepare-map
COPY finalize.py /usr/local/bin/finalize-map.py
COPY verify.py /usr/local/bin/verify-map.py
COPY filter_tiger.py /usr/local/bin/filter-tiger.py
COPY region.py /usr/local/bin/region-map.py
RUN chmod +x /usr/local/bin/prepare-map
ENTRYPOINT ["/usr/local/bin/prepare-map"]
