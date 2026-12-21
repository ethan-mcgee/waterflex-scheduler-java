"""Guard the weekly image scan: what fails it, what it only lists, and that no image escapes it."""
import contextlib
import io
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "infra"))
import summarize_image_scan as scan  # noqa: E402


def match(identifier="CVE-2026-1", severity="High", state="fixed", versions=("1.2",), package="zlib", version="1.1"):
    return {"vulnerability": {"id": identifier, "severity": severity, "fix": {"state": state, "versions": list(versions)}},
            "artifact": {"name": package, "version": version}}


def report(*matches):
    return {"matches": list(matches), "source": {"type": "image"}}


class SummaryTest(unittest.TestCase):
    def run_on(self, content):
        with tempfile.TemporaryDirectory() as folder:
            path, target = Path(folder) / "grype.json", Path(folder) / "summary.md"
            if content is not None:
                path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
            output = io.StringIO()
            with mock.patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(target)}), contextlib.redirect_stdout(output):
                code = scan.main(["web", str(path)])
            self.assertEqual(target.read_text(encoding="utf-8"), output.getvalue())
            return code, output.getvalue()

    def test_a_finding_with_a_fix_fails_at_any_severity(self):
        for severity in scan.SEVERITIES:
            with self.subTest(severity=severity):
                code, text = self.run_on(report(match(severity=severity)))
                self.assertEqual(code, 1)
                self.assertIn(f"| {severity} | CVE-2026-1 | zlib | 1.1 | 1.2 |", text)

    def test_a_finding_without_a_fix_is_listed_and_passes(self):
        for state in ["not-fixed", "wont-fix", "unknown", ""]:
            with self.subTest(state=state):
                code, text = self.run_on(report(match(severity="Critical", state=state, versions=())))
                self.assertEqual(code, 0)
                self.assertIn("1 without a fix yet: 1 critical", text)
                self.assertIn("| Critical | CVE-2026-1 | zlib | 1.1 | n/a |", text)

    def test_a_fix_without_a_version_still_fails_and_says_so(self):
        entry = match()
        entry["vulnerability"]["fix"]["versions"] = None
        code, text = self.run_on(report(entry))
        self.assertEqual(code, 1)
        self.assertIn("| not stated |", text)

    def test_a_clean_image_passes(self):
        code, text = self.run_on(report())
        self.assertEqual(code, 0)
        self.assertIn("No finding has a fix to take.", text)

    def test_repeats_count_once_and_the_most_severe_comes_first(self):
        code, text = self.run_on(report(match("CVE-2026-2", "Low"), match(), match()))
        self.assertEqual(code, 1)
        self.assertIn("**2 finding(s) have a fix: 1 high, 1 low.**", text)
        self.assertLess(text.index("CVE-2026-1"), text.index("CVE-2026-2"))

    def test_a_missing_or_malformed_report_fails(self):
        no_severity, no_fix, no_package = match(), match(), match()
        no_severity["vulnerability"]["severity"] = None
        del no_fix["vulnerability"]["fix"]
        no_package["artifact"]["name"] = ""
        for name, content in {"missing": None, "empty": "", "not JSON": "{", "a list": [], "no matches": {"source": {}},
                              "null matches": {"matches": None, "source": {}}, "no source": {"matches": []},
                              "a match that is not an object": report("x"), "no severity": report(no_severity),
                              "no fix": report(no_fix), "no package": report(no_package),
                              "an unknown state": report(match(state="soon")),
                              "an unknown severity": report(match(severity="Severe"))}.items():
            with self.subTest(report=name):
                code, text = self.run_on(content)
                self.assertEqual(code, 1)
                self.assertIn("**No usable scan report:**", text)

    def test_the_arguments_are_required(self):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(scan.main(["web"]), 2)


class WorkflowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = (ROOT / ".github/workflows/maintenance.yml").read_text(encoding="utf-8")

    def test_every_dockerfile_is_built_and_scanned(self):
        dockerfiles = {path.relative_to(ROOT).as_posix() for pattern in ["*/Dockerfile", "infra/map-import/Dockerfile", "infra/images/*/Dockerfile"]
                       for path in ROOT.glob(pattern)}
        self.assertGreaterEqual(len(dockerfiles), 11)
        self.assertEqual(set(re.findall(r"(?m)^            dockerfile: (\S+)$", self.text)), dockerfiles)

    def test_the_summary_decides_and_never_the_scanner(self):
        self.assertEqual(self.text.count("uses: anchore/scan-action@"), 2)
        self.assertEqual(self.text.count("fail-build: false"), 2)
        self.assertEqual(self.text.count("run: python3 infra/summarize_image_scan.py "), 2)
        self.assertNotIn("continue-on-error", self.text)
        self.assertNotIn("only-fixed", self.text, "findings without a fix are listed too")

    def test_every_exception_is_one_version_with_a_reason(self):
        # An entry for a whole package or a bare vulnerability would hide later findings as well.
        lines = (ROOT / ".grype.yaml").read_text(encoding="utf-8").splitlines()
        entries = [index for index, line in enumerate(lines) if line.startswith("  - ")]
        self.assertTrue(entries)
        for index in entries:
            with self.subTest(line=index + 1):
                self.assertRegex(lines[index - 1], r"^  # ")
                self.assertEqual(lines[index], "  - package:")
                self.assertRegex(lines[index + 1], r"^      name: \S+$")
                self.assertRegex(lines[index + 2], r"^      version: \S+$")


if __name__ == "__main__":
    unittest.main()
