# Upstream starting points

The upstream projects this repository started from, with the version used here and the source revision checked:

- **[Timefold quickstarts](https://github.com/TimefoldAI/timefold-quickstarts/tree/stable/getting-started/spring-boot-integration)**
  - **Version used here:** Starting configuration. This repository now runs Spring Boot 4.1.2 and Timefold Solver 2.7.1 (`timefold.version` in `pom.xml`).
  - **Source revision checked 2026-10-22:** `76993a35123a127f9b630a8f7a37a1fbe76a24b0` (`stable`, which still uses Spring Boot 4.1.1).
- **[GraphHopper](https://github.com/graphhopper/graphhopper/tree/11.1)**
  - **Version used here:** 11.1 (`routing-service/pom.xml`).
  - **Source revision checked 2026-10-22:** `ebb578f4e94db72e82f2f8d3bc69417758e16e1c` (tag `11.1`).
- **[Nominatim Docker](https://github.com/mediagis/nominatim-docker)**
  - **Version used here:** Docker image 5.3.
  - **Source revision checked 2026-10-22:** `44bb833a05eaf714e53f471cd8f95d3b4b8acd59` (checked 2026-09-16; the image is pinned by digest in `infra/images/nominatim/Dockerfile`, which adds its distribution's fixes).
- **[Planetiler](https://github.com/onthegomap/planetiler/tree/v0.11.2)**
  - **Version used here:** 0.11.2, with fixes on top (`infra/images/planetiler/Dockerfile`).
  - **Source revision checked 2026-12-21:** `2c7abb8a27b17b0e6e37c3a5437d3edb304c50bb` (the revision the image reports).
- **[go-pmtiles](https://github.com/protomaps/go-pmtiles/tree/v1.31.2)**
  - **Version used here:** v1.31.2, compiled here with a patched Go and patched modules (`infra/images/pmtiles/Dockerfile`).
  - **Source revision checked 2026-12-21:** `a3e4951ea6a0477b784c27c1dcbfd9c130878c5a` (tag `v1.31.2`).
- **[Prometheus](https://github.com/prometheus/prometheus/tree/v3.17.0)**
  - **Version used here:** 3.17.0, compiled here with a patched Go (`infra/images/prometheus/Dockerfile`).
  - **Source revision checked 2026-12-21:** `09044a3c117f4690a75518ae0ef591a9c7181939` (tag `v3.17.0`).
- **[Apache Maven Wrapper](https://github.com/apache/maven-wrapper/tree/maven-wrapper-3.3.4)**
  - **Version used here:** Wrapper 3.3.4 in `only-script` mode (no `maven-wrapper.jar`), Maven distribution 3.10.3 from Google's copy of Maven Central (`.mvn/wrapper/maven-wrapper.properties`).
  - **Source revision checked 2026-10-22:** `c82bcee2275b9ee2afd0fab17fdec05e1c6f67aa` (tag `maven-wrapper-3.3.4`).
- **[HiGHS](https://github.com/ERGO-Code/HiGHS/tree/v1.16.1)**
  - **Version used here:** 1.16.1, compiled from the sources in the `highs-sys` 1.16.1 crate and linked statically into the Rust engine through the `highs` 2.4.0 crate (`scheduler-rs/Cargo.lock`). MIT license.
  - **Source revision checked 2026-12-24:** `ae2dc9ee986af5687dc9c0bf2759f3d5e8b558da` (tag `v1.16.1`).

The routing code follows GraphHopper's [Java car profile example](https://github.com/graphhopper/graphhopper/blob/11.1/example/src/main/java/com/graphhopper/example/RoutingExample.java). No upstream source code was copied into the services.
