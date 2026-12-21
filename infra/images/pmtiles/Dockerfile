# The local stack's tile server: go-pmtiles 1.31.2 compiled again from its release with a patched Go and patched modules,
# in the pinned image. A Go program carries its libraries inside, so upgrading packages cannot fix it. Return to the
# upstream image when a release is built with fixed ones.
FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
RUN apk add --no-cache git
WORKDIR /src
ARG VERSION=1.31.2
ARG COMMIT=a3e4951ea6a0477b784c27c1dcbfd9c130878c5a
RUN git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$VERSION" https://github.com/protomaps/go-pmtiles . \
    && test "$(git rev-parse HEAD)" = "$COMMIT"
RUN go get github.com/aws/aws-sdk-go-v2/aws/protocol/eventstream@v1.7.8 github.com/aws/aws-sdk-go-v2/service/s3@v1.97.3 \
      github.com/go-jose/go-jose/v4@v4.1.6 go.mongodb.org/mongo-driver@v1.17.7 \
      go.opentelemetry.io/otel/sdk@v1.47.0 go.opentelemetry.io/otel/trace@v1.47.0 \
      golang.org/x/net@v0.64.0 golang.org/x/text@v0.44.0 google.golang.org/grpc@v1.83.2 \
    && go mod tidy
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=v$VERSION" -o /out/go-pmtiles

FROM protomaps/go-pmtiles:v1.31.2@sha256:06574f01f55a78f78f887bc7ebf729a5c093c0d6e17d9876300cfcb0758b59d3
COPY --from=build /out/go-pmtiles /go-pmtiles
ARG REVISION=dev
LABEL org.opencontainers.image.revision=$REVISION org.opencontainers.image.title=waterflex-scheduler-pmtiles
