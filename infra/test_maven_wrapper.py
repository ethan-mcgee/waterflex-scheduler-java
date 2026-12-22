"""Guard how Maven starts and where it downloads from: a script-only wrapper, and a copy of Maven Central asked first."""
import re
import unittest
import xml.etree.ElementTree as ElementTree
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PROPERTIES = ".mvn/wrapper/maven-wrapper.properties"
# Maven Central answers 429 to addresses that ask too much, and GitHub's runners share theirs.
COPY = "https://maven-central.storage-download.googleapis.com/maven2"
CENTRAL = "https://repo.maven.apache.org/maven2"
NAMESPACE = {"m": "http://maven.apache.org/SETTINGS/1.2.0"}


def read_properties():
    pairs = re.findall(r"^([A-Za-z0-9]+)=(\S+)$", (ROOT / PROPERTIES).read_text(encoding="utf-8"), re.M)
    return dict(pairs)


class MavenWrapperTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.properties = read_properties()

    def test_wrapper_runs_from_the_scripts_alone(self):
        self.assertEqual(self.properties.get("distributionType"), "only-script")
        self.assertFalse((ROOT / ".mvn/wrapper/maven-wrapper.jar").exists(), "only-script never reads the wrapper jar")
        for script in ["mvnw", "mvnw.cmd"]:
            with self.subTest(script=script):
                self.assertNotIn("maven-wrapper.jar", (ROOT / script).read_text(encoding="utf-8"))

    def test_distribution_is_a_pinned_release_zip(self):
        url = self.properties.get("distributionUrl")
        self.assertIsNotNone(url, f"{PROPERTIES} has no distributionUrl")
        self.assertRegex(url, f"^{re.escape(COPY)}/org/apache/maven/apache-maven/"
                              r"(\d+\.\d+\.\d+)/apache-maven-\1-bin\.zip$")

    def test_distribution_has_no_single_checksum(self):
        # The service images build in eclipse-temurin:25-jdk, which has no unzip, so mvnw fetches the .tar.gz there
        # while CI and mvnw.cmd fetch the .zip. One distributionSha256Sum cannot match both archives.
        self.assertNotIn("distributionSha256Sum", self.properties)

    def test_maven_needs_no_jvm_flags(self):
        # .mvn/jvm.config only enabled native access for JAnsi, which Maven 3.10.1 replaced with a pure-Java shim.
        self.assertFalse((ROOT / ".mvn/jvm.config").exists())
        self.assertNotIn("jvm.config", (ROOT / ".gitattributes").read_text(encoding="utf-8"))

    def test_every_build_reads_the_repository_settings(self):
        # From the root folder, not the caller's: the study scripts run mvnw with -f from elsewhere.
        arguments = (ROOT / ".mvn/maven.config").read_text(encoding="utf-8").splitlines()
        self.assertIn("--global-settings=${session.rootDirectory}/.mvn/settings.xml", arguments)
        # Maven otherwise starts by asking Central for its index, with half a minute of retries when Central refuses.
        self.assertIn("-Daether.remoteRepositoryFilter.prefixes.resolvePrefixFiles.central=false", arguments)
        # The service images build with the same settings.
        for service in ["scheduler-service", "routing-service"]:
            with self.subTest(service=service):
                self.assertIn("COPY .mvn .mvn\n", (ROOT / service / "Dockerfile").read_text(encoding="utf-8"))

    def test_the_copy_is_asked_before_maven_central_and_checksums_must_match(self):
        settings = ElementTree.parse(ROOT / ".mvn/settings.xml").getroot()
        profile = settings.find("m:profiles/m:profile", NAMESPACE)
        self.assertEqual([item.text for item in settings.findall("m:activeProfiles/m:activeProfile", NAMESPACE)],
                         [profile.findtext("m:id", None, NAMESPACE)])
        for kind in ["m:repositories/m:repository", "m:pluginRepositories/m:pluginRepository"]:
            with self.subTest(kind=kind):
                repositories = profile.findall(kind, NAMESPACE)
                self.assertEqual([item.findtext("m:url", None, NAMESPACE) for item in repositories], [COPY, CENTRAL])
                self.assertEqual(repositories[1].findtext("m:id", None, NAMESPACE), "central", "or Maven adds its own")
                self.assertEqual({item.findtext("m:releases/m:checksumPolicy", None, NAMESPACE) for item in repositories}, {"fail"})

    def test_plain_http_repositories_stay_blocked(self):
        # Maven's own global settings block them, and this file takes their place.
        mirror = ElementTree.parse(ROOT / ".mvn/settings.xml").getroot().find("m:mirrors/m:mirror", NAMESPACE)
        self.assertEqual([mirror.findtext(f"m:{name}", None, NAMESPACE) for name in ["mirrorOf", "blocked"]], ["external:http:*", "true"])


if __name__ == "__main__":
    unittest.main()
