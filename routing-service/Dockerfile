FROM eclipse-temurin:25-jdk@sha256:eb239215d8ac266fa3bee3a79b24274dcfb53ce7e762d24d2147685435b1aaec AS build
WORKDIR /src
COPY .mvn .mvn
COPY mvnw pom.xml ./
COPY scheduler-service/pom.xml scheduler-service/pom.xml
COPY calculation-engine/pom.xml calculation-engine/pom.xml
COPY routing-service routing-service
RUN chmod +x mvnw && ./mvnw -q -pl routing-service -am -DskipTests package
FROM eclipse-temurin:25-jre@sha256:9d77fb5aea608a432ba5d27f56955e785b8f7f2f646672f702d1c662d4de556c
# Runs as a fixed unprivileged user, uid and gid 10001, the same in both service images.
# It loads its prepared graph without writing (routing.graph.read-only), so the map volume is mounted read-only.
RUN groupadd --system --gid 10001 waterflex \
    && useradd --system --uid 10001 --gid waterflex --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin waterflex
WORKDIR /app
COPY --from=build /src/routing-service/target/routing-service-0.1.0-SNAPSHOT.jar app.jar
# The release tag and commit this image was built from (infra/release-vm.sh); docker image inspect shows them.
# Declared in this stage only, so another tag of the same tree reuses the build stage.
ARG RELEASE=dev
ARG REVISION=dev
LABEL org.opencontainers.image.version=$RELEASE org.opencontainers.image.revision=$REVISION \
      org.opencontainers.image.title=waterflex-scheduler-routing org.opencontainers.image.description="WaterFlex scheduler routing: road times for one metro"
USER 10001:10001
EXPOSE 8001
ENTRYPOINT ["java", "-jar", "app.jar"]
