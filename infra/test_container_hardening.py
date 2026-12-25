"""Guard the container hardening: digest-pinned images, non-root service images and the read-only road graph."""
import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
COMPOSE_FILES = ["docker-compose.yml", "docker-compose.map-preview.yml", "docker-compose.map-active.yml",
                 "docker-compose.metro-paso-robles.yml",
                 "deploy/vm/docker-compose.yml", "deploy/vm/sandbox.override.yml", "deploy/vm/rehearsal.override.yml"]
DOCKERFILES = ["scheduler-service/Dockerfile", "scheduler-rs/Dockerfile", "routing-service/Dockerfile",
               "web/Dockerfile", "infra/map-import/Dockerfile",
               *sorted(path.relative_to(ROOT).as_posix() for path in (ROOT / "infra/images").glob("*/Dockerfile"))]
# Go programs carry their libraries inside, so these are compiled again instead of upgraded.
REBUILT = {"infra/images/prometheus/Dockerfile", "infra/images/pmtiles/Dockerfile"}
SERVICES = ["scheduler-service", "scheduler-rs", "routing-service"]
# Images built from this repository are tagged locally, so they carry no registry digest.
# Built here and tagged by commit: a literal tag, or the release's commit with dev as the default.
LOCAL_TAG = r"(?:[\w.-]+|\$\{[A-Z_]+:-[\w.-]+\})"
# A pool's image is named after the scheduler it runs (SCHEDULER_BOOKING_ENGINE, SCHEDULER_DAILY_ENGINE).
LOCAL_NAME = r"waterflex-[\w-]+(?:\$\{SCHEDULER_(?:BOOKING|DAILY)_ENGINE:-engine\})?"
LOCAL_IMAGE = re.compile(rf"^({LOCAL_NAME}:{LOCAL_TAG}|\$\{{SCHEDULER_IMAGE:-{LOCAL_NAME}:{LOCAL_TAG}\}})$")
PINNED = re.compile(r"^(?P<name>[\w./-]+:[\w.-]+)@sha256:[0-9a-f]{64}$")


def read(relative):
    return (ROOT / relative).read_text(encoding="utf-8")


def service(text, name):
    match = re.search(rf"^  {re.escape(name)}:\n(.*?)(?=^  [\w-]+:\n|^\S|\Z)", text, re.M | re.S)
    if match is None:
        raise AssertionError(f"no service {name}")
    return match.group(1)


class ImagePinTest(unittest.TestCase):
    def references(self):
        for relative in COMPOSE_FILES:
            for image in re.findall(r"^\s+image: (\S+)$", read(relative), re.M):
                yield relative, image
        for relative in DOCKERFILES:
            stages = set()
            for image, stage in re.findall(r"^FROM (\S+)(?: AS (\S+))?$", read(relative), re.M):
                if image not in stages:
                    yield relative, image
                stages.add(stage)

    def test_every_third_party_image_is_pinned_by_digest(self):
        for relative, image in self.references():
            with self.subTest(file=relative, image=image):
                if not LOCAL_IMAGE.match(image):
                    self.assertRegex(image, PINNED)

    def test_one_tag_has_one_digest_everywhere(self):
        digests = {}
        for relative, image in self.references():
            if PINNED.match(image):
                name = PINNED.match(image).group("name")
                with self.subTest(file=relative, image=name):
                    self.assertEqual(digests.setdefault(name, image), image)


    def test_compose_files_name_only_images_built_here(self):
        # The weekly scan and Dependabot both work from the Dockerfiles, so an upstream image here would escape them.
        for relative in COMPOSE_FILES:
            for image in re.findall(r"^\s+image: (\S+)$", read(relative), re.M):
                with self.subTest(file=relative, image=image):
                    self.assertRegex(image, LOCAL_IMAGE)


class PatchedImageTest(unittest.TestCase):
    def test_every_image_takes_its_distributions_fixes(self):
        for relative in DOCKERFILES:
            with self.subTest(file=relative):
                text = read(relative)
                if relative in REBUILT:
                    self.assertRegex(text, r"(?m)^FROM golang:\S+ AS build$")
                    self.assertIn("COPY --from=build /out/", text)
                    continue
                # The date comes before the upgrade, so changing it is what makes Docker run the upgrade again.
                self.assertRegex(text, r"(?m)^ARG PATCHED=\d{4}-\d{2}-\d{2}$")
                self.assertRegex(text[text.index("ARG PATCHED="):], r"RUN [^\n]*(?:apk upgrade|apt-get [^\n]*upgrade)")
                # In what ships: the final stage, or the stage it starts from.
                final = text[text.rindex("FROM "):]
                parent = final.split()[1]
                shipped = final if "@sha256" in parent else re.search(
                    rf"^FROM \S+ AS {re.escape(parent)}\n(.*?)(?=^FROM )", text, re.M | re.S).group(1)
                self.assertIn("ARG PATCHED=", shipped)

    def test_a_rebuilt_program_is_the_version_of_the_image_it_goes_into(self):
        # Dependabot moves the image's tag alone; the source's version and commit then need moving by hand.
        for relative in sorted(REBUILT):
            with self.subTest(file=relative):
                text = read(relative)
                version = re.search(r"(?m)^ARG VERSION=(\S+)$", text).group(1)
                self.assertRegex(text[text.rindex("FROM "):], rf"^FROM \S+:v{re.escape(version)}@sha256:")
                self.assertRegex(text, r"(?m)^ARG COMMIT=[0-9a-f]{40}$")

    def test_every_third_party_image_names_itself_and_its_revision(self):
        for relative in DOCKERFILES:
            if relative.startswith("infra/images/"):
                with self.subTest(file=relative):
                    name = relative.split("/")[2]
                    family = "waterflex-sandbox" if name == "node" else "waterflex-scheduler"
                    self.assertIn("LABEL org.opencontainers.image.revision=$REVISION "
                                  f"org.opencontainers.image.title={family}-{name}\n", read(relative))


class NonRootImageTest(unittest.TestCase):
    def test_services_run_as_uid_10001(self):
        for name in SERVICES:
            with self.subTest(service=name):
                runtime = read(f"{name}/Dockerfile").split("\nFROM ")[-1]
                self.assertIn("useradd --system --uid 10001 --gid waterflex", runtime)
                # The user is set after the program is copied and before the service starts; only metadata (the release's
                # build arguments, labels and environment) comes between.
                self.assertRegex(runtime, r"COPY --from=build [^\n]+\n(?:(?:#|ARG |LABEL |ENV | )[^\n]*\n)*USER 10001:10001\n(EXPOSE \d+\n)?ENTRYPOINT ")


class VmComposeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = read("deploy/vm/docker-compose.yml")

    def test_services_built_here_drop_every_capability(self):
        self.assertIn('x-hardened: &hardened\n  cap_drop: [ALL]\n  security_opt: ["no-new-privileges:true"]\n', self.text)
        self.assertRegex(self.text, r"x-scheduler-image: &scheduler-image\n  <<: \*hardened\n")
        for name in ["routing-omaha", "prometheus"]:
            with self.subTest(service=name):
                self.assertTrue(service(self.text, name).startswith("    <<: *hardened\n"))

    def test_proxy_keeps_only_the_capabilities_nginx_needs(self):
        proxy = service(self.text, "scheduler-proxy")
        self.assertIn("    cap_drop: [ALL]\n    cap_add: [CHOWN, DAC_OVERRIDE, SETGID, SETUID]\n", proxy)
        self.assertIn('    security_opt: ["no-new-privileges:true"]\n', proxy)

    def test_routing_reads_its_map_volume_read_only(self):
        routing = service(self.text, "routing-omaha")
        self.assertIn('      ROUTING_GRAPH_READ_ONLY: "true"\n', routing)
        self.assertIn('    volumes: ["maps:/maps:ro"]\n', routing)


class DevelopmentComposeTest(unittest.TestCase):
    def test_serving_routing_mounts_maps_read_only(self):
        for relative, name in [("docker-compose.yml", "routing-service"), ("docker-compose.map-preview.yml", "routing-preview")]:
            with self.subTest(service=name):
                self.assertIn('    volumes: ["map-data:/maps:ro"]\n', service(read(relative), name))

    def test_only_routing_prepare_writes_the_graph(self):
        prepare = service(read("docker-compose.yml"), "routing-prepare")
        self.assertIn('    profiles: ["map-import"]\n', prepare)
        self.assertIn('      ROUTING_GRAPH_READ_ONLY: "false"\n', prepare)
        self.assertIn('    volumes: ["map-data:/maps"]\n', prepare)
        script = read("infra/prepare-map.ps1")
        # The flexible graph, then the contraction hierarchy graph.
        self.assertEqual(len(re.findall(r"--profile map-import run --rm [^\n]* routing-prepare\n", script)), 2)
        self.assertNotIn("routing-service --spring.main.web-application-type=none", script)


if __name__ == "__main__":
    unittest.main()
