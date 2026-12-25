"""Guard the parallel CI gates and coverage that are easy to lose when moving jobs."""
import json
import re
import sys
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_scope  # noqa: E402

WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/ci.yml"
SOLVER_WORKFLOW = WORKFLOW.parent / "solver-assertions.yml"
# The jobs a run may leave out, by the output of `changes` that chooses each (infra/ci_scope.py).
CHOSEN = {"infrastructure-evidence": "evidence", "api-compatibility": "api", "java-javac": "java", "java-nullability": "java", "rust-engine": "engine", "portal-checks": "portal", "portal-image": "image",
          "integration-core": "integration", "vm-stack": "vm", "rust-pools": "pool", "browser-regressions": "browser"}


class ParallelCiContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = WORKFLOW.read_text(encoding="utf-8")
        cls.jobs = dict(re.findall(
            r"^  ([\w-]+):\n(.*?)(?=^  [\w-]+:\n|\Z)",
            cls.text.split("jobs:\n", 1)[1], re.M | re.S))
        # A job may take another's steps whole ("steps: *name"). They are read as if they were written out.
        for key, job in cls.jobs.items():
            for name in re.findall(r"(?m)^    steps: \*([\w-]+)$", job):
                steps = re.search(rf"^    steps: &{name}\n((?:(?:      .*)?\n)+)", cls.text, re.M).group(1)
                cls.jobs[key] = job.replace(f"    steps: *{name}\n", f"    steps:\n{steps}")

    def test_every_job_is_chosen_by_the_first(self):
        aggregates = {"build-and-unit", "booking-and-optimizer-integration"}
        self.assertEqual(set(self.jobs), {"changes", *CHOSEN, *aggregates})
        self.assertEqual(set(CHOSEN.values()), set(ci_scope.LABELS))
        changes = self.jobs["changes"]
        for name in ci_scope.LABELS:
            with self.subTest(output=name):
                self.assertIn(f"      {name}: ${{{{ steps.scope.outputs.{name} }}}}\n", changes)
        # Whether a merged branch held all of main is read from the history, and what passed there from its run.
        self.assertIn("fetch-depth: 0", changes)
        self.assertIn("    permissions:\n      contents: read\n", changes)
        self.assertIn("      actions: read\n", changes)
        self.assertIn("GH_TOKEN: ${{ github.token }}", changes)
        self.assertIn("EVENT: ${{ github.event_name }}", changes)
        self.assertIn('run: python3 infra/ci_scope.py --event "$EVENT"', changes)
        for key, name in CHOSEN.items():
            with self.subTest(job=key):
                self.assertTrue(self.jobs[key].startswith(f"    needs: changes\n    if: needs.changes.outputs.{name} == 'true'\n"))
                # What passed in a pull request is found by the jobs' names, so a renamed job must be renamed in the script.
                self.assertRegex(self.jobs[key], rf"(?m)^    name: {re.escape(ci_scope.LABELS[name])}( \(.+\))?$")

    def test_a_change_to_a_script_a_job_runs_runs_that_job(self):
        for key, name in CHOSEN.items():
            if name in ci_scope.ALWAYS:
                continue
            for path in sorted(set(re.findall(r"\binfra/[\w./-]*\w", self.jobs[key])) - {"infra/test_ci_workflow_contract.py"}):
                target = WORKFLOW.parents[2] / path
                with self.subTest(job=key, path=path):
                    self.assertTrue(target.exists())
                    self.assertIn(name, ci_scope.jobs_for([f"{path}/package.json" if target.is_dir() else path]))

    def test_the_whole_suite_can_be_run_on_a_branch_without_publishing_images(self):
        self.assertRegex(self.text.split("jobs:\n", 1)[0], r"(?m)^  workflow_dispatch:$")
        images = (WORKFLOW.parent / "images.yml").read_text(encoding="utf-8")
        self.assertIn("github.event.workflow_run.event == 'push'", images)

    def test_downloads_from_github_are_retried(self):
        downloads = re.findall(r"(?m)^ +curl .*https://github\.com/.*$", self.text)
        self.assertEqual(len(downloads), 2)
        for line in downloads:
            with self.subTest(download=line.strip()):
                self.assertRegex(line, r"--connect-timeout \d+ --max-time \d+ --retry \d+ --retry-all-errors")

    def test_aggregates_require_success_from_every_dependency(self):
        groups = {
            "build-and-unit": ["java-javac", "java-nullability", "rust-engine", "portal-checks", "portal-image", "infrastructure-evidence", "api-compatibility"],
            "booking-and-optimizer-integration": ["integration-core", "vm-stack", "rust-pools"],
        }
        for gate, dependencies in groups.items():
            with self.subTest(gate=gate):
                job = self.jobs[gate]
                self.assertIn("    if: always()\n", job)
                self.assertIn(f"needs: [{', '.join(['changes', *dependencies])}]", job)
                expression = re.search(r"ALL_SUCCEEDED: \$\{\{ (.*?) \}\}", job).group(1)
                # Skipped is fine only for a job `changes` left out: one skipped for any other reason was never checked.
                self.assertEqual(expression, " && ".join(["needs.changes.result == 'success'", *(
                    f"(needs.{key}.result == 'success' || (needs.{key}.result == 'skipped' && needs.changes.outputs.{CHOSEN[key]} == 'false'))"
                    for key in dependencies)]))
                self.assertIn('run: test "$ALL_SUCCEEDED" = true', job)
                for key in dependencies:
                    self.assertIn(key, self.jobs)
                    self.assertNotIn("continue-on-error:", self.jobs[key])

    @staticmethod
    def steps(job):
        """The job's steps by name, in order, each with its whole text."""
        named = re.findall(r"^      - name: ([^\n]+)\n(.*?)(?=^      (?:- |#)|\Z)", re.split(r"(?m)^    steps:(?: &[\w-]+)?\n", job, maxsplit=1)[1], re.M | re.S)
        return dict(named)

    def matrix(self, key, axis):
        values = re.search(rf"^    strategy:\n      fail-fast: false\n      matrix:\n        {axis}: \[([^\]]+)\]$", self.jobs[key], re.M)
        self.assertIsNotNone(values, f"{key} runs every {axis}, whichever fails")
        return values.group(1).split(", ")

    def test_every_integration_check_runs_in_exactly_one_part(self):
        # A step whose condition names no part of the matrix is skipped in every run, and the job still passes.
        parts = self.matrix("integration-core", "part")
        steps = self.steps(self.jobs["integration-core"])
        condition = r"(?m)^        if: matrix\.part == '([\w-]+)'$"
        checks = {name: re.findall(condition, body) for name, body in steps.items()
                  if "run-check.mjs" in body or "test:schema-contract" in body or "-Dtest=*IT" in body}
        self.assertGreaterEqual(len(checks), 22)
        for name, named in checks.items():
            with self.subTest(step=name):
                self.assertEqual(len(named), 1)
                self.assertIn(named[0], parts)
        self.assertEqual({named[0] for named in checks.values()}, set(parts))
        for name, body in steps.items():
            for part in re.findall(r"matrix\.part [!=]= '([^']*)'", body):
                with self.subTest(step=name):
                    self.assertIn(part, parts)
        # The load tool uses the token the conformance kit's step issued.
        self.assertEqual(checks["Host conformance kit against the scheduler"], checks["API load tool against the scheduler"])
        # Every part has a jar: tested in one, only packaged in the others.
        self.assertIn("if: matrix.part == 'contracts'", steps["Immutable snapshot, reservation and database admission gates"])
        self.assertIn("if: matrix.part != 'contracts'", steps["Package the scheduler"])

    def test_the_v1_contract_is_compared_with_the_one_it_replaces_by_a_pinned_oasdiff(self):
        job = self.jobs["api-compatibility"]
        self.assertRegex(job, r"oasdiff/releases/download/v\d+\.\d+\.\d+/oasdiff_\d+\.\d+\.\d+_linux_amd64\.tar\.gz")
        self.assertRegex(job, r'echo "[0-9a-f]{64}  \$RUNNER_TEMP/oasdiff\.tar\.gz" \| sha256sum --check')
        self.assertIn("github.event.pull_request.base.sha || github.event.before || 'refs/heads/main'", job)
        self.assertIn('git fetch --no-tags --depth=1 origin "$BASE_SHA"', job)
        self.assertIn('python3 infra/openapi_compat.py --against FETCH_HEAD --oasdiff "$RUNNER_TEMP/oasdiff"', job)

    def test_the_vm_stack_is_built_and_checked_through_the_proxy(self):
        job = self.jobs["vm-stack"]
        self.assertIn('run: bash infra/check-vm-stack.sh "$RUNNER_TEMP/vm-stack" "$PART"', job)
        self.assertIn("PART: ${{ matrix.part }}", job)
        self.assertIn('docker login --username "$DOCKERHUB_USERNAME" --password-stdin', job)
        self.assertIn("cache-dependency-path: infra/host-conformance/package-lock.json", job)
        self.assertIn("      DIAGNOSTICS: vm-stack-${{ matrix.part }}-diagnostics\n", job)
        self.assertIn("          name: ${{ env.DIAGNOSTICS }}\n", job)
        self.assertEqual(job.count("if: failure()"), 2)
        script = (WORKFLOW.parents[2] / "infra/check-vm-stack.sh").read_text(encoding="utf-8")
        for check in ("promtool check config", "-tls1_1 -cipher 'DEFAULT@SECLEVEL=0'", "ALPN protocol: h2", "00000000000000c3",
                      "--token-env SCHEDULER_STUDY_TOKEN", "--command=revoke-token", "stop scheduler-booking scheduler-daily",
                      "protocols+=(--http2)"):
            self.assertIn(check, script)
        # Run as dependencies, the token commands would replace the database under the schedulers they are for.
        self.assertEqual(script.count("run --rm --no-deps -T scheduler-admin"), 2)
        self.assertNotIn("run --rm -T", script)
        # Each part of the matrix is a part of the script, and the two together are all of it.
        parts = self.matrix("vm-stack", "part")
        self.assertEqual(re.findall(r"(?m)^if runs ([\w-]+); then$", script), parts)
        self.assertIn(f"case $part in all | {' | '.join(parts)})", script)

    def test_the_rust_pools_get_the_vm_stacks_checks(self):
        job = self.jobs["rust-pools"]
        self.assertRegex(self.text, r"(?m)^  rust-pools:\n(?:    .*\n)+    steps: \*vm-stack-steps\n")
        self.assertEqual(list(self.steps(job)), list(self.steps(self.jobs["vm-stack"])))
        self.assertIn("      PART: proxy\n      SCHEDULER_BOOKING_ENGINE: rs\n      SCHEDULER_DAILY_ENGINE: rs\n", job)
        self.assertNotIn("matrix.", job, "this job has no matrix, so each value of one would be empty")
        # Only here: the other job runs the Java scheduler in both pools, and has no use for the Rust one's image.
        self.assertNotRegex(self.jobs["vm-stack"], r"SCHEDULER_\w+_ENGINE:")
        self.assertIn("if: env.SCHEDULER_DAILY_ENGINE == 'rs'\n", self.steps(job)["Build the Rust scheduler's image"])
        # The image to take the compiled program from is the one images.yml keeps under this tag.
        images = (WORKFLOW.parent / "images.yml").read_text(encoding="utf-8")
        self.assertIn('cache="$registry/waterflex-scheduler-rs:cache"', images)
        self.assertIn('/waterflex-scheduler-rs:cache" .\n', job)
        # Without this the job would pass with the Java scheduler in both pools.
        script = (WORKFLOW.parents[2] / "infra/check-vm-stack.sh").read_text(encoding="utf-8")
        self.assertIn('expect "$1 runs the scheduler it is set to"', script)
        for pool in ("booking", "daily"):
            self.assertIn(f'  engine scheduler-{pool} "${{SCHEDULER_{pool.upper()}_ENGINE:-}}"\n', script)
        # The kit, the way back to the Java scheduler in the booking pool, and the kit again on what the Rust one stored.
        steps = ['  kit "conformance kit" ', 'SCHEDULER_BOOKING_ENGINE="" "${compose[@]}" up ', '    engine scheduler-booking ""\n',
                 '    kit "conformance kit after the change" ']
        self.assertEqual([script.count(step) for step in steps], [1] * len(steps))
        self.assertEqual(sorted(steps, key=script.index), steps)

    def test_the_vm_stack_builds_the_third_party_images_it_cannot_pull(self):
        job = self.jobs["vm-stack"]
        self.assertIn("fetch-depth: 0", job)
        pull = self.steps(job)["Pull the published third-party images"]
        self.assertIn("revisions=$(bash infra/image-revisions.sh HEAD)", pull)
        self.assertIn('read -r _ _ vendor _ <<< "$revisions"', pull)
        # The pull policy changes only after every image was pulled; until then Compose's own ("build") stands.
        self.assertLess(pull.index("exit 0"), pull.index("VENDOR_PULL_POLICY=never"))
        root = WORKFLOW.parents[2]
        compose = (root / "deploy/vm/docker-compose.yml").read_text(encoding="utf-8")
        script = (root / "infra/check-vm-stack.sh").read_text(encoding="utf-8")
        for name in re.search(r"for name in ([\w ]+); do", pull).group(1).split():
            with self.subTest(image=name):
                self.assertIn(f"image: waterflex-scheduler-{name}:${{VENDOR_REVISION:-dev}}\n"
                              "    pull_policy: ${VENDOR_PULL_POLICY:-build}\n", compose)
        # `up --build` would ignore the pull policy and compile Prometheus again.
        self.assertNotRegex(script, r"(?m)^[^#\n]* up [^\n]*--build")

    def test_the_portal_image_is_built_and_run(self):
        # The browser tests run `next dev` on the runner, so nothing else in CI runs the image Compose runs.
        job = self.jobs["portal-image"]
        self.assertIn('run: bash infra/check-web-image.sh "$RUNNER_TEMP/web-image"', job)
        self.assertIn('docker login --username "$DOCKERHUB_USERNAME" --password-stdin', job)
        root = WORKFLOW.parents[2]
        script = (root / "infra/check-web-image.sh").read_text(encoding="utf-8")
        # Every command Compose gives the image, so one added there is added to the check.
        commands = set()
        for name in ["docker-compose.yml", "docker-compose.metro-paso-robles.yml"]:
            for block in re.split(r"(?m)^  (?=[\w-]+:$)", (root / name).read_text(encoding="utf-8")):
                if re.search(r"(?m)^    build: \./web$|image: waterflex-scheduler-web:local", block):
                    for line in re.findall(r"(?m)^    command: (\[.*\])$", block):
                        commands.add(" ".join(json.loads(line)[:3]))
        self.assertGreaterEqual(len(commands), 4)
        for command in sorted(commands):
            with self.subTest(command=command):
                self.assertIn(command, script)

    def test_postgres_service_pulls_are_authenticated(self):
        # Anonymous Docker Hub pulls share a rate limit with every job on the runner's IP; logged-in pulls use the account's own limit.
        services = self.text.count("image: postgres:16\n")
        self.assertGreater(services, 0)
        login = """image: postgres:16
        credentials:
          username: ${{ secrets.DOCKERHUB_USERNAME }}
          password: ${{ secrets.DOCKERHUB_TOKEN }}
"""
        self.assertEqual(self.text.count(login), services)

    def test_integration_isolation_and_unique_diagnostics(self):
        job = self.jobs["integration-core"]
        self.assertIn("image: postgres:16", job)
        self.assertIn("npm ci && npm run prisma:generate", job)
        self.assertIn("./mvnw", job)
        self.assertIn("infra/fixture-routing.mjs", job)
        self.assertIn("if: failure()", job)
        artifacts = re.findall(r"(?m)^          name: (.+)$", self.text)
        self.assertEqual(len(artifacts), len(set(artifacts)), "each job uploads its own diagnostics")
        # The jobs of one matrix upload to the same run, where a second artifact of the same name fails.
        for key, axis in [("integration-core", "part"), ("vm-stack", "part"), ("browser-regressions", "segment")]:
            with self.subTest(job=key):
                self.assertRegex(self.jobs[key], rf"(?m)^(?:          name|      DIAGNOSTICS): .*\$\{{\{{ matrix\.{axis} \}}\}}")
        named = re.findall(r"(?m)^      DIAGNOSTICS: (.+)$", self.text)
        self.assertEqual(len(named), len(set(named) - set(artifacts)))

    def test_the_remote_solver_is_gone(self):
        # The owner removed the remote solver pool on 2026-11-13; the embedded solver is the only calculation path.
        self.assertNotIn("integration-remote", self.jobs)
        self.assertNotIn("solver-service", self.text)
        self.assertNotIn("SCHEDULER_CALCULATION_MODE", self.text)

    def test_retired_portal_endpoints_are_not_exercised(self):
        self.assertNotIn("integration-reservations", self.jobs)
        self.assertNotIn("integration-time-off", self.jobs)
        for retired in ["test:booking:integration", "test:bounded-booking:integration", "test:search-cancellation:integration",
                        "test:reservation:integration", "test-booking-offer-limit", "BOOKING_OFFER_LIMIT",
                        "test:optimizer:integration", "test:time-off:integration", "test:multi-depot:integration",
                        "test:dealership:integration", "ROUTING_PREWARM_ENABLED"]:
            self.assertNotIn(retired, self.text)

    def test_evidence_job_has_java_for_real_process_regressions(self):
        self.assertIn("actions/setup-java@v6", self.jobs["infrastructure-evidence"])
        self.assertIn("java-version: '25'", self.jobs["infrastructure-evidence"])

    def test_both_compilers_verify_benchmark_reactor(self):
        for key, profile in [("java-javac", "campaign-benchmark"),
                             ("java-nullability", "campaign-benchmark,nullability")]:
            self.assertIn(f"./mvnw -P{profile} clean verify", self.jobs[key])
            self.assertNotIn("-DskipTests", self.jobs[key])

    def test_the_rust_engine_is_built_as_committed(self):
        job = self.jobs["rust-engine"]
        self.assertIn("        working-directory: scheduler-rs\n", job)
        self.assertIn("run: cargo clippy --workspace --all-targets --locked -- -D warnings\n", job)
        # Tests that need a database are left out unless they are asked for, and then find it in this variable.
        self.assertIn("run: cargo test --workspace --locked -- --include-ignored\n", job)
        self.assertRegex(job, r"(?m)^      SCHEDULER_TEST_DATABASE_URL: postgresql://postgres:test@127\.0\.0\.1:5432/postgres$")
        toolchain = (WORKFLOW.parents[2] / "scheduler-rs/rust-toolchain.toml").read_text(encoding="utf-8")
        self.assertRegex(toolchain, r'(?m)^channel = "\d+\.\d+\.\d+"$')


class SolverCampaignContractTest(unittest.TestCase):
    def test_a_night_is_left_out_only_when_the_solver_did_not_change(self):
        text = SOLVER_WORKFLOW.read_text(encoding="utf-8")
        triggers, jobs = text.split("jobs:\n", 1)
        self.assertRegex(triggers, r"(?m)^    - cron: ")
        # Both look at the same code: what a pull request triggers on, a night compares.
        paths = [path.removesuffix("/**") for path in re.findall(r"(?m)^      - '(.+)'$", triggers)]
        self.assertGreaterEqual(len(paths), 4)
        self.assertEqual(re.search(r'git diff --quiet "\$last" HEAD -- (.+); then', jobs).group(1).split(), paths)
        changed, campaigns = jobs.split("  assertions:\n", 1)
        self.assertIn("    if: github.event_name == 'schedule'\n", changed)
        self.assertIn("fetch-depth: 0", changed)
        self.assertIn("event=schedule&branch=main&status=success&per_page=1", changed)
        # A pull request, a run by hand and a comparison that failed give no answer, and run the campaigns.
        self.assertTrue(campaigns.startswith("    needs: changed\n"))
        self.assertIn("    if: ${{ !cancelled() && needs.changed.outputs.solver != 'false' }}\n", campaigns)


if __name__ == "__main__":
    unittest.main()
