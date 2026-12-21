# Prometheus 3.17.0 compiled again from its release with a patched Go and golang.org/x/net, in the pinned image: a Go
# program carries its libraries inside, so upgrading packages cannot fix it. Return to the upstream image when a release
# is built with fixed ones.
FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
RUN apk add --no-cache bash findutils git
WORKDIR /src
ARG VERSION=3.17.0
ARG COMMIT=09044a3c117f4690a75518ae0ef591a9c7181939
ARG WEB_UI_SHA256=7ccce00ce1179e1b9efb28c82b63b6bed11b6503be9a371cb364f6be9cb84d01
RUN git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$VERSION" https://github.com/prometheus/prometheus . \
    && test "$(git rev-parse HEAD)" = "$COMMIT"
# The release's own built web pages, embedded as its build does.
RUN wget -q -O /tmp/ui.tar.gz "https://github.com/prometheus/prometheus/releases/download/v$VERSION/prometheus-web-ui-$VERSION.tar.gz" \
    && echo "$WEB_UI_SHA256  /tmp/ui.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/ui.tar.gz -C web/ui && bash scripts/compress_assets.sh
RUN go get golang.org/x/net@v0.64.0
# The release's tags and version fields (.promu.yml), so /metrics and --version name the same release.
RUN flags="-X github.com/prometheus/common/version.Version=$VERSION -X github.com/prometheus/common/version.Revision=$COMMIT" \
    && flags="$flags -X github.com/prometheus/common/version.Branch=HEAD -X github.com/prometheus/common/version.BuildUser=waterflex" \
    && CGO_ENABLED=0 go build -tags netgo,builtinassets -ldflags "$flags" -o /out/ ./cmd/prometheus ./cmd/promtool

FROM prom/prometheus:v3.17.0@sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c
COPY --from=build /out/prometheus /out/promtool /bin/
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-scheduler-prometheus
