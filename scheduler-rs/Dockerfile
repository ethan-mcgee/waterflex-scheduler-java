# The Rust scheduler, built from the repository's root like the Java images (scheduler-rs/README.md, "The image").
FROM rust:1.100.1-slim-trixie@sha256:ad7ede69a91f2774ba938f9beeb7971568f056854f269b7be7b27cfb4d72062e AS build
# HiGHS is compiled from C++, and its header is read with libclang.
RUN apt-get update && apt-get install -y --no-install-recommends cargo-auditable ccache cmake g++ libclang-dev make \
    && rm -rf /var/lib/apt/lists/*
# Writes the names and versions of the crates into the program, as its section .dep-v0. Without them the weekly image scan
# would see only Debian's packages (docs/operations-runbook.md, "The weekly image scan").
ENV CARGO_BUILD="cargo auditable build"
# pgo.sh builds everything twice, but HiGHS comes out the same both times. The second build takes it from this cache, and so
# does a later build of the image on the same machine.
ENV CMAKE_C_COMPILER_LAUNCHER=ccache CMAKE_CXX_COMPILER_LAUNCHER=ccache CCACHE_DIR=/ccache CCACHE_BASEDIR=/src CCACHE_NOHASHDIR=1
WORKDIR /src
# The base image brings rustup; rust-toolchain.toml says which compiler it installs.
COPY scheduler-rs/rust-toolchain.toml ./
RUN rustup toolchain install && rustup component add llvm-tools
COPY scheduler-rs/ ./
# The oldest processor the program runs on. Servers have had x86-64-v3, which adds AVX2, since about 2015. The program
# names it, so that on an older one the system refuses to start it ("CPU ISA level is lower than required") instead of
# stopping it at the first instruction that is missing. Only GNU's linker writes that name; the compiler's own does not.
ARG CPU=x86-64-v3
ARG TARGETARCH
RUN --mount=type=cache,target=/ccache if [ "$TARGETARCH" = amd64 ]; then \
        export RUSTFLAGS="-C target-cpu=$CPU -C linker-features=-lld -C link-arg=-Wl,-z,$CPU"; \
    fi \
    && ./pgo.sh -p service \
    && mv target/*-linux-gnu/release/scheduler /usr/local/bin/ \
    && readelf -S /usr/local/bin/scheduler | grep -F .dep-v0 \
    && if [ "$TARGETARCH" = amd64 ]; then readelf -n /usr/local/bin/scheduler | grep "x86 ISA needed:.*$CPU"; fi

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-25
# HiGHS needs C++'s standard library.
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends libstdc++6 && rm -rf /var/lib/apt/lists/*
# Runs as a fixed unprivileged user, uid and gid 10001, the same in every service image. It writes nothing in the image.
RUN groupadd --system --gid 10001 waterflex \
    && useradd --system --uid 10001 --gid waterflex --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin waterflex
COPY --from=build /usr/local/bin/scheduler /usr/local/bin/scheduler
# The release tag and commit this image was built from (infra/release-vm.sh); /health and the start log report them.
# Declared in this stage only, so another commit of the same sources reuses the compiled program.
ARG RELEASE=dev
ARG REVISION=dev
LABEL org.opencontainers.image.version=$RELEASE org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.title=waterflex-scheduler-rs org.opencontainers.image.description="WaterFlex scheduler in Rust: daily and repair calculations behind /api/v1"
ENV SCHEDULER_RELEASE=$RELEASE SCHEDULER_REVISION=$REVISION
USER 10001:10001
EXPOSE 8000
ENTRYPOINT ["scheduler"]
