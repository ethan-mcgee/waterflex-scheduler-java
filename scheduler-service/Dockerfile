FROM eclipse-temurin:25-jdk@sha256:a3004be8af9de358fb952d3535a3c3475d16d32430b9dff29f91a6fb8f9c8677 AS build
WORKDIR /src
COPY .mvn .mvn
COPY mvnw pom.xml ./
COPY scheduler-service scheduler-service
COPY calculation-engine calculation-engine
COPY routing-service/pom.xml routing-service/pom.xml
RUN chmod +x mvnw && ./mvnw -q -pl scheduler-service -am -DskipTests package
FROM eclipse-temurin:25-jre@sha256:daac5882d913911e9e6a8636545b89fa774963a97a2f18f57825d288246ff15a
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
# pebble is the Ubuntu base image's service manager, which nothing here starts.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* /usr/bin/pebble
# Runs as a fixed unprivileged user, uid and gid 10001, the same in both service images.
# It writes nothing in the image; a study's flight recordings go to a mounted folder (SCHEDULER_STUDY_PROFILES).
RUN groupadd --system --gid 10001 waterflex \
    && useradd --system --uid 10001 --gid waterflex --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin waterflex
WORKDIR /app
COPY --from=build /src/scheduler-service/target/scheduler-service-0.1.0-SNAPSHOT.jar app.jar
# The release tag and commit this image was built from (infra/release-vm.sh); /health and the start log report them.
# Declared in this stage only, so another tag of the same tree reuses the build stage.
ARG RELEASE=dev
ARG REVISION=dev
LABEL org.opencontainers.image.version=$RELEASE org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.title=waterflex-scheduler-engine org.opencontainers.image.description="WaterFlex scheduler: booking, daily and repair calculations behind /api/v1"
ENV SCHEDULER_RELEASE=$RELEASE SCHEDULER_REVISION=$REVISION
USER 10001:10001
EXPOSE 8000
ENTRYPOINT ["java", "-jar", "app.jar"]
