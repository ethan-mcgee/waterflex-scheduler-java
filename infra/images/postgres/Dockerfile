# The stacks' databases: the pinned Postgres with its distribution's fixes, and gosu, which its entrypoint uses to leave
# root, compiled again from the same release with a patched Go. A Go program carries its libraries inside, so upgrading
# packages cannot fix it.
FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
RUN apk add --no-cache git
WORKDIR /src
ARG GOSU=1.20
ARG GOSU_COMMIT=29b939aa5bd4dc588af765b8248f6e39150d2565
RUN git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$GOSU" https://github.com/tianon/gosu . \
    && test "$(git rev-parse HEAD)" = "$GOSU_COMMIT"
RUN go get golang.org/x/sys@v0.51.0 && go mod tidy
RUN CGO_ENABLED=0 go build -trimpath -ldflags '-d -w' -o /out/gosu .

FROM postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
RUN apk upgrade --no-cache
COPY --from=build /out/gosu /usr/local/bin/gosu
# The base image names the gosu release it carries, so a new base with another one stops here.
RUN gosu --version | grep -q "^$GOSU_VERSION " && gosu nobody true
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-scheduler-postgres
