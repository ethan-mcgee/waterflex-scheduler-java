"""Check which CI jobs a change runs: too few hides a break until main, and too many wastes the runners."""
import contextlib
import io
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import ci_scope


ROOT = Path(__file__).resolve().parents[1]
ALL = set(ci_scope.JOBS)
PORTAL = {"portal", "browser"}


class RulesTest(unittest.TestCase):
    def test_what_each_kind_of_change_runs(self):
        cases = {
            # The jobs are chosen by these, so a change to them is checked in full.
            ".github/workflows/ci.yml": ALL,
            "infra/ci_scope.py": ALL,
            "infra/summarize-tests.py": ALL,
            # Text, other workflows and study tools: the always-run jobs cover them.
            "README.md": set(),
            "web/notes.md": set(),
            ".github/workflows/images.yml": set(),
            ".github/dependabot.yml": set(),
            "infra/backtest_api.py": set(),
            "infra/deploy-vm.ps1": set(),
            "infra/map-import/regions/omaha.json": set(),
            # Java.
            "pom.xml": {"java", "integration", "vm"},
            ".mvn/settings.xml": {"java", "integration", "vm"},
            "calculation-engine/src/main/java/A.java": {"java", "integration", "vm"},
            "scheduler-service/src/main/java/A.java": {"java", "integration", "vm", "portal"},
            "scheduler-service/src/test/java/AIT.java": {"java", "integration"},
            "scheduler-service/Dockerfile": {"vm"},
            "routing-service/src/main/java/A.java": {"java"},
            "campaign-benchmark/pom.xml": {"java"},
            "experiments/configs/corpus-v1.json": {"java"},
            "docs/api/openapi-v1.yaml": {"java", "portal", "integration"},
            # The portal.
            "web/app/work-orders/schedule/ScheduleView.tsx": PORTAL,
            "web/app/globals.css": PORTAL,
            "web/tests/scheduleFit.spec.ts": PORTAL,
            "web/public/google/google-maps-logo.svg": PORTAL,
            "web/lib/calendarFitCore.ts": PORTAL | {"integration"},
            "web/lib/calendarFitCore.test.ts": {"portal"},
            "web/app/api/schedule/drive/route.ts": PORTAL | {"integration"},
            "web/package-lock.json": PORTAL | {"integration", "image"},
            "web/prisma/migrations/20261222_x/migration.sql": PORTAL | {"integration", "image"},
            "web/scripts/overnight-worker.ts": PORTAL | {"integration", "image"},
            "web/Dockerfile": {"image"},
            "docker-compose.yml": {"image"},
            # The scheduler VM.
            "deploy/vm/nginx.conf": {"vm"},
            "infra/images/nginx/Dockerfile": {"vm"},
            "infra/images/postgres/Dockerfile": {"vm", "image"},
            "infra/host-conformance/conformance.ts": {"portal", "integration", "vm"},
        }
        for path, expected in cases.items():
            with self.subTest(path=path):
                self.assertEqual(ci_scope.jobs_for([path]), expected)

    def test_a_change_to_several_parts_runs_the_jobs_of_each(self):
        self.assertEqual(ci_scope.jobs_for(["README.md", "routing-service/src/main/java/A.java", "web/Dockerfile"]), {"java", "image"})

    def test_a_path_no_rule_names_runs_everything(self):
        for path in ["new-service/src/Main.java", "infra/new-tool/check.py", "Makefile"]:
            with self.subTest(path=path):
                self.assertIsNone(ci_scope.rule_for(path))
                self.assertEqual(ci_scope.jobs_for(["README.md", path]), ALL)

    def test_nothing_to_judge_by_runs_everything(self):
        self.assertEqual(ci_scope.jobs_for([]), ALL)

    def test_wildcards_match_whole_names(self):
        # `*` stays in its folder, and a pattern without one is that file alone.
        self.assertIsNone(ci_scope.rule_for("infra/new-folder/tool.py"))
        self.assertIsNone(ci_scope.rule_for("pom.xml.bak"))
        self.assertEqual(ci_scope.rule_for("docker-compose.map-active.yml")[0], "docker-compose*.yml")

    def test_every_rule_names_known_jobs_and_a_file_of_the_repository(self):
        listed = subprocess.run(["git", "-C", str(ROOT), "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
                                check=True, capture_output=True, text=True, encoding="utf-8")
        used = {rule[0] for path in listed.stdout.split("\0") if path and (rule := ci_scope.rule_for(path)) is not None}
        for pattern, jobs in ci_scope.RULES:
            with self.subTest(pattern=pattern):
                self.assertLessEqual(set(jobs), ALL)
                self.assertIn(pattern, used, "a rule for a file that is gone, or that an earlier rule already decides")


class ChangedPathsTest(unittest.TestCase):
    """The files are read from a merge commit, as GitHub checks a pull request out."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.repository = Path(folder.name)
        self.git("init", "--quiet", "--initial-branch=main")
        for path in ["pom.xml", "web/Dockerfile", "web/app/page.tsx"]:
            self.write(path, f"first {path}\n" * 20)
        self.commit("base")

    def git(self, *arguments):
        identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"]
        subprocess.run(["git", "-C", str(self.repository), *identity, *arguments], check=True, capture_output=True)

    def write(self, path, text):
        target = self.repository / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def commit(self, message):
        self.git("add", "--all")
        self.git("commit", "--quiet", "--message", message)

    def merge(self):
        """Main moves on, and the pull request's branch is merged into it."""
        self.git("switch", "--quiet", "main")
        self.write("deploy/vm/nginx.conf", "changed on main, not by the pull request\n")
        self.commit("main moved on")
        self.git("merge", "--quiet", "--no-ff", "--message", "merge", "feature")

    def run_main(self, event):
        output, summary = self.repository / "output", self.repository / "summary"
        here = os.getcwd()
        os.chdir(self.repository)
        try:
            with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(output), "GITHUB_STEP_SUMMARY": str(summary)}), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(ci_scope.main(["--event", event]), 0)
        finally:
            os.chdir(here)
        return dict(line.split("=") for line in output.read_text(encoding="utf-8").splitlines()), summary.read_text(encoding="utf-8")

    def test_only_what_the_pull_request_changes_counts(self):
        self.git("switch", "--quiet", "--create", "feature")
        self.write("web/app/Página nueva.tsx", "new\n")
        self.git("rm", "--quiet", "pom.xml")
        self.git("mv", "web/Dockerfile", "web/Dockerfile.old")
        self.commit("feature")
        self.merge()
        # Deleted, moved (under both names) and beyond ASCII; not what main changed meanwhile.
        self.assertEqual(sorted(ci_scope.changed_paths(self.repository)),
                         ["pom.xml", "web/Dockerfile", "web/Dockerfile.old", "web/app/Página nueva.tsx"])

    def test_a_pull_request_writes_its_choice_for_the_other_jobs(self):
        self.git("switch", "--quiet", "--create", "feature")
        self.write("web/app/page.tsx", "changed\n")
        self.commit("feature")
        self.merge()
        outputs, summary = self.run_main("pull_request")
        self.assertEqual(outputs, {name: "true" if name in PORTAL else "false" for name in ci_scope.JOBS})
        self.assertIn("- **Portal checks:** runs.", summary)
        self.assertIn("- **VM stack over HTTPS:** skipped, nothing it checks changed.", summary)

    def test_every_other_run_checks_everything(self):
        self.git("switch", "--quiet", "--create", "feature")
        self.write("README.md", "changed\n")
        self.commit("feature")
        self.merge()
        for event in ["push", "workflow_dispatch"]:
            with self.subTest(event=event):
                outputs, summary = self.run_main(event)
                self.assertEqual(set(outputs.values()), {"true"})
                self.assertNotIn("skipped", summary)
                (self.repository / "output").unlink()

    def test_a_commit_that_is_no_merge_checks_everything(self):
        self.assertIsNone(ci_scope.changed_paths(self.repository))
        self.assertEqual(set(self.run_main("pull_request")[0].values()), {"true"})


if __name__ == "__main__":
    unittest.main()
