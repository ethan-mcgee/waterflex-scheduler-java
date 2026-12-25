"""Check which CI jobs a run gets: a pull request too few hides a break until main, and main too few hides it for good."""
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
PROJECT = "owner/project"
# The jobs of a run by the names GitHub lists them under, one entry for each part.
NAMES = {
    "evidence": ["Infrastructure and evidence"],
    "api": ["Public API compatibility"],
    "java": ["Java build and tests (javac)", "Java build and tests (nullability)"],
    "engine": ["Rust engine"],
    "portal": ["Portal checks"],
    "image": ["Portal image"],
    "integration": ["Database and core workflows (contracts)", "Database and core workflows (public-api)", "Database and core workflows (portal)"],
    "vm": ["VM stack over HTTPS (proxy)", "VM stack over HTTPS (failover)"],
    "pool": ["Rust daily pool over HTTPS"],
    "browser": ["Browser regressions (schedule)", "Browser regressions (other)"],
}


def answers(head, passed, run_conclusion="success", **conclusions):
    """GitHub's answers about a pull request's run on this commit; a job that is not named as passed was left out."""
    jobs = [{"name": "Changed parts", "conclusion": "success"}, {"name": "Build and unit", "conclusion": "success"}]
    for name, listed in NAMES.items():
        jobs += [{"name": job, "conclusion": conclusions.get(name, ["success"] * 9)[part] if name in passed else "skipped"}
                 for part, job in enumerate(listed)]

    def github(path):
        if path == f"repos/{PROJECT}/actions/workflows/ci.yml/runs?event=pull_request&head_sha={head}&per_page=1":
            return {"workflow_runs": [{"id": 7, "head_sha": head, "conclusion": run_conclusion}]}
        if path == f"repos/{PROJECT}/actions/runs/7/jobs?per_page=100":
            return {"jobs": jobs}
        raise AssertionError(f"unexpected request: {path}")
    return github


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
            "scheduler-service/src/main/java/A.java": {"java", "integration", "vm", "pool", "portal"},
            "scheduler-service/src/test/java/AIT.java": {"java", "integration"},
            "scheduler-service/Dockerfile": {"vm"},
            "routing-service/src/main/java/A.java": {"java"},
            "campaign-benchmark/pom.xml": {"java"},
            "experiments/configs/corpus-v1.json": {"java"},
            "scheduler-service/src/main/resources/db/migration/V9__x.sql": {"java", "engine", "integration", "vm", "pool", "portal"},
            "docs/api/openapi-v1.yaml": {"java", "engine", "portal", "integration"},
            # The Rust scheduler, and what it shares with Java.
            "scheduler-rs/crates/engine/src/timing.rs": {"engine", "pool"},
            "scheduler-rs/crates/engine/tests/daily.rs": {"engine"},
            "scheduler-rs/README.md": set(),
            "scheduler-rs/crates/service/src/store.rs": {"engine", "pool"},
            "scheduler-rs/fixtures/route-timings.jsonl": {"java", "engine"},
            "scheduler-rs/Dockerfile": {"engine", "pool"},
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
            "deploy/vm/nginx.conf": {"vm", "pool"},
            "infra/images/nginx/Dockerfile": {"vm", "pool"},
            "infra/images/postgres/Dockerfile": {"vm", "pool", "image"},
            "infra/host-conformance/conformance.ts": {"portal", "integration", "vm", "pool"},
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


class PassedBeforeMergingTest(unittest.TestCase):
    def passed(self, github):
        with mock.patch.object(ci_scope, "github", github):
            return ci_scope.passed_before_merging("abc", PROJECT)

    def test_a_job_counts_when_all_its_parts_passed(self):
        self.assertEqual(self.passed(answers("abc", NAMES)), (set(ci_scope.LABELS), 7))

    def test_a_job_the_pull_request_left_out_did_not_pass(self):
        self.assertEqual(self.passed(answers("abc", ["evidence", "api", "portal", "browser"])), ({"evidence", "api", "portal", "browser"}, 7))

    def test_one_part_without_a_pass_is_enough_to_run_the_job_again(self):
        for conclusion in ["failure", "cancelled", "skipped", None]:
            with self.subTest(conclusion=conclusion):
                passed, _ = self.passed(answers("abc", NAMES, vm=["success", conclusion]))
                self.assertEqual(passed, set(ci_scope.LABELS) - {"vm"})

    def test_a_job_the_run_does_not_list_did_not_pass(self):
        # A job added or renamed on main has no result under its name in an older run.
        with mock.patch.dict(NAMES, {"vm": []}):
            passed, _ = self.passed(answers("abc", NAMES))
        self.assertEqual(passed, set(ci_scope.LABELS) - {"vm"})

    def test_a_run_that_did_not_pass_as_a_whole_counts_for_nothing(self):
        # None is a run still going, when a pull request is merged before its checks end.
        for conclusion in ["failure", "cancelled", None]:
            with self.subTest(conclusion=conclusion):
                self.assertEqual(self.passed(answers("abc", NAMES, run_conclusion=conclusion)), (set(), None))

    def test_no_run_or_one_of_another_commit_counts_for_nothing(self):
        for runs in [[], [{"id": 7, "head_sha": "other", "conclusion": "success"}]]:
            with self.subTest(runs=runs):
                self.assertEqual(self.passed(lambda path, runs=runs: {"workflow_runs": runs}), (set(), None))


class RepositoryTest(unittest.TestCase):
    """The files are read from a merge commit, as GitHub checks a pull request out and as main gets it."""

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

    def merge_a_branch_that_holds_main(self, *options):
        """The pull request's branch had all of main when it was checked and merged. Returns its last commit."""
        self.git("switch", "--quiet", "--create", "feature")
        self.write("web/app/page.tsx", "changed\n")
        self.commit("feature")
        self.git("switch", "--quiet", "main")
        self.git("merge", "--quiet", "--no-ff", *options, "--message", "merge", "feature")
        return self.head("feature")

    def head(self, name):
        return subprocess.run(["git", "-C", str(self.repository), "rev-parse", name], check=True, capture_output=True, text=True).stdout.strip()

    def run_main(self, event, github=None):
        """The outputs and the summary of a run. GitHub is asked nothing unless its answers are given."""
        output, summary = self.repository / "output", self.repository / "summary"
        for file in (output, summary):
            file.unlink(missing_ok=True)
        github = github or mock.Mock(side_effect=AssertionError("GitHub was asked"))
        here = os.getcwd()
        os.chdir(self.repository)
        try:
            with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(output), "GITHUB_STEP_SUMMARY": str(summary), "GITHUB_REPOSITORY": PROJECT}), \
                    mock.patch.object(ci_scope, "github", github), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(ci_scope.main(["--event", event]), 0)
        finally:
            os.chdir(here)
        return dict(line.split("=") for line in output.read_text(encoding="utf-8").splitlines()), summary.read_text(encoding="utf-8")

    def assert_everything_runs(self, outputs, summary):
        self.assertEqual(outputs, dict.fromkeys(ci_scope.LABELS, "true"))
        self.assertNotIn("skipped", summary)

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
        self.assertEqual(outputs, {name: "true" if name in PORTAL | set(ci_scope.ALWAYS) else "false" for name in ci_scope.LABELS})
        self.assertIn("- **Portal checks:** runs.", summary)
        self.assertIn("- **VM stack over HTTPS:** skipped, nothing it checks changed.", summary)

    def test_a_run_started_by_hand_checks_everything(self):
        self.merge_a_branch_that_holds_main()
        self.assert_everything_runs(*self.run_main("workflow_dispatch"))

    def test_a_commit_that_is_no_merge_checks_everything(self):
        self.assertIsNone(ci_scope.changed_paths(self.repository))
        for event in ["pull_request", "push"]:
            with self.subTest(event=event):
                self.assert_everything_runs(*self.run_main(event))

    def test_main_runs_only_what_the_pull_request_left_out(self):
        head = self.merge_a_branch_that_holds_main()
        passed = PORTAL | set(ci_scope.ALWAYS)
        outputs, summary = self.run_main("push", answers(head, passed))
        self.assertEqual(outputs, {name: "false" if name in passed else "true" for name in ci_scope.LABELS})
        self.assertIn("- **Portal checks:** skipped, passed in the pull request.", summary)
        self.assertIn("- **VM stack over HTTPS:** runs.", summary)

    def test_main_runs_nothing_again_after_a_pull_request_that_ran_everything(self):
        outputs, _ = self.run_main("push", answers(self.merge_a_branch_that_holds_main(), NAMES))
        self.assertEqual(set(outputs.values()), {"false"})

    def test_main_checks_everything_when_it_had_moved_on(self):
        # The pull request's checks saw an older main, so nobody has checked these files together.
        self.git("switch", "--quiet", "--create", "feature")
        self.write("web/app/page.tsx", "changed\n")
        self.commit("feature")
        self.merge()
        self.assert_everything_runs(*self.run_main("push"))

    def test_main_checks_everything_when_it_had_moved_on_to_the_same_files(self):
        # Main took the same change another way. The merge has the branch's files, but the pull request's checks may have
        # seen it with an older main.
        self.git("switch", "--quiet", "--create", "feature")
        self.write("web/app/page.tsx", "changed\n")
        self.commit("feature")
        self.git("switch", "--quiet", "main")
        self.write("web/app/page.tsx", "changed\n")
        self.commit("the same change")
        self.git("merge", "--quiet", "--no-ff", "--message", "merge", "feature")
        self.assertEqual(self.head("HEAD^{tree}"), self.head("feature^{tree}"))
        self.assert_everything_runs(*self.run_main("push"))

    def test_main_checks_everything_when_the_merge_was_changed_by_hand(self):
        self.merge_a_branch_that_holds_main("--no-commit")
        self.write("web/app/page.tsx", "changed while merging\n")
        self.commit("merge")
        self.assertEqual(len(ci_scope._parents(self.repository)), 2)
        self.assert_everything_runs(*self.run_main("push"))

    def test_main_checks_everything_when_the_pull_request_had_not_passed(self):
        head = self.merge_a_branch_that_holds_main()
        self.assert_everything_runs(*self.run_main("push", answers(head, NAMES, run_conclusion="failure")))

    def test_main_checks_everything_when_github_gives_no_usable_answer(self):
        self.merge_a_branch_that_holds_main()
        refused = subprocess.CalledProcessError(1, "gh")
        cases = {"no gh": FileNotFoundError("gh"), "refused": refused, "no answer": subprocess.TimeoutExpired("gh", 60), "not JSON": ValueError("bad JSON")}
        for name, problem in cases.items():
            with self.subTest(problem=name):
                self.assert_everything_runs(*self.run_main("push", mock.Mock(side_effect=problem)))
        for answer in [{}, {"workflow_runs": None}, {"workflow_runs": [{}]}, []]:
            with self.subTest(answer=answer):
                outputs, summary = self.run_main("push", mock.Mock(return_value=answer))
                self.assert_everything_runs(outputs, summary)


if __name__ == "__main__":
    unittest.main()
