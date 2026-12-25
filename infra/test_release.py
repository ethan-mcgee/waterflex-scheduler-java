"""Guard the VM's releases: images tagged by commit, the build stamped into them, and infra/release-vm.sh's inputs."""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
REVISION = re.compile(r"^[0-9a-f]{12}$")
# The patched third-party images the VM runs (infra/images).
VENDORED = ["nginx", "postgres", "prometheus", "nominatim"]
# Each pool's setting picks its image and what builds it: empty for the Java scheduler, rs for the Rust one.
ENGINES = {"booking": "SCHEDULER_BOOKING_ENGINE", "daily": "SCHEDULER_DAILY_ENGINE"}


def bash():
    """Git Bash on Windows (plain bash there is WSL, which reads C:/ paths as relative folders), bash elsewhere."""
    if sys.platform == "win32":
        path = Path(r"C:\Program Files\Git\bin\bash.exe")
        return str(path) if path.exists() else None
    return shutil.which("bash")


def measures_free_space(shell):
    """Whether df answers as the VM's does. A Mac's knows no --output, so vm-stage.sh stops there at its first check."""
    return subprocess.run([shell, "-c", "df --output=avail -BG /"], capture_output=True).returncode == 0


def read(relative):
    return (ROOT / relative).read_text(encoding="utf-8")


def final_stage(dockerfile):
    return dockerfile[dockerfile.rindex("\nFROM "):]


class ReleaseTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.compose = read("deploy/vm/docker-compose.yml")
        cls.script = read("infra/release-vm.sh")
        cls.revisions = read("infra/image-revisions.sh")
        cls.workflow = read(".github/workflows/images.yml")
        cls.example = dict(re.findall(r"^(\w+)=(\S*)$", read("deploy/vm/.env.example"), re.M))

    def test_images_are_tagged_by_commit(self):
        self.assertIn("image: ${SCHEDULER_IMAGE:-waterflex-scheduler-engine:${SCHEDULER_REVISION:-dev}}", self.compose)
        self.assertIn("image: waterflex-scheduler-routing:${ROUTING_REVISION:-dev}", self.compose)
        self.assertNotRegex(self.compose, r"waterflex-scheduler-\w+:vm\b")
        self.assertIn('args: { RELEASE: "${SCHEDULER_RELEASE:-dev}", REVISION: "${SCHEDULER_REVISION:-dev}" }', self.compose)
        self.assertIn('args: { RELEASE: "${SCHEDULER_RELEASE:-dev}", REVISION: "${ROUTING_REVISION:-dev}" }', self.compose)

    def test_every_image_carries_the_build_it_came_from(self):
        for service in ["scheduler-service", "scheduler-rs", "routing-service"]:
            stage = final_stage(read(f"{service}/Dockerfile"))
            with self.subTest(service=service):
                self.assertIn("ARG RELEASE=dev", stage)
                self.assertIn("ARG REVISION=dev", stage)
                self.assertIn("LABEL org.opencontainers.image.version=$RELEASE org.opencontainers.image.revision=$REVISION", stage)
                # Over the base image's own (ubuntu), which docker image inspect would show otherwise.
                self.assertRegex(stage, r"org\.opencontainers\.image\.title=waterflex-scheduler-\w+ ")
        # /health and the start log read them (BuildInfo, and the Rust service's settings).
        for service in ["scheduler-service", "scheduler-rs"]:
            self.assertIn("ENV SCHEDULER_RELEASE=$RELEASE SCHEDULER_REVISION=$REVISION", final_stage(read(f"{service}/Dockerfile")))

    def test_the_vm_never_rebuilds_a_release_on_up(self):
        self.assertEqual(self.example["SCHEDULER_PULL_POLICY"], "missing")
        self.assertEqual(self.example["ROUTING_PULL_POLICY"], "missing")
        self.assertEqual(self.example["VENDOR_PULL_POLICY"], "missing")
        self.assertIn("pull_policy: ${ROUTING_PULL_POLICY:-build}", self.compose)
        for key in ["SCHEDULER_RELEASE", "SCHEDULER_REVISION", "ROUTING_REVISION", "VENDOR_REVISION"]:
            self.assertEqual(self.example[key], "", f"{key} is the release script's to write")
            self.assertIn(f"set_key {key} ", self.script)
        for key in ["SCHEDULER_PULL_POLICY", "ROUTING_PULL_POLICY", "VENDOR_PULL_POLICY"]:
            self.assertIn(f"set_key {key} missing", self.script, "a later up keeps the release's images")
        self.assertIn("export SCHEDULER_PULL_POLICY=missing ROUTING_PULL_POLICY=missing", self.script)
        self.assertIn("export VENDOR_REVISION=$vendor VENDOR_PULL_POLICY=missing", self.script)

    def test_the_patched_third_party_images_are_released_like_the_scheduler(self):
        # Compose runs them, CI publishes them, the VM pulls them and the weekly scan reads them, all by the same names.
        for name in VENDORED:
            with self.subTest(image=name):
                self.assertRegex(self.compose, rf"image: waterflex-scheduler-{name}:\$\{{VENDOR_REVISION:-dev\}}\n"
                                 rf"    pull_policy: \$\{{VENDOR_PULL_POLICY:-build\}}\n")
                self.assertTrue((ROOT / "infra/images" / name / "Dockerfile").is_file())
        self.assertEqual(self.compose.count("${VENDOR_REVISION:-dev}\n"), len(VENDORED))
        names = " ".join(VENDORED)
        self.assertIn(f"for name in {names}; do", self.workflow)
        self.assertIn(f"vendored=({names})", self.script)
        self.assertIn(", ".join(f"'{name}'" for name in VENDORED), read("infra/deploy-vm.ps1"))
        self.assertIn(f"image: [engine, rs, routing, {', '.join(VENDORED)}]", read(".github/workflows/maintenance.yml"))
        for name in VENDORED:
            self.assertIn(f"waterflex-scheduler-{name}:$vendor", read("infra/ship-images.sh"))
        self.assertIn("[[ $vendor != none ]]", self.workflow)

    def test_each_pool_can_run_the_rust_scheduler(self):
        # One setting picks the image and what builds it, for one pool alone; without it the pool runs Java.
        for relative, image in [("deploy/vm/docker-compose.yml",
                                 "image: ${SCHEDULER_IMAGE:-waterflex-scheduler-${%s:-engine}:${SCHEDULER_REVISION:-dev}}"),
                                ("docker-compose.yml", "image: waterflex-scheduler-${%s:-engine}:local")]:
            text = read(relative)
            for pool, setting in ENGINES.items():
                with self.subTest(file=relative, pool=pool):
                    service = re.search(rf"(?m)^  scheduler-{pool}:\n((?:    .*\n)+)", text).group(1)
                    for line in [image % setting, "dockerfile: scheduler-${%s:-service}/Dockerfile" % setting]:
                        self.assertIn(f" {line}\n", service)
                        self.assertEqual(text.count(line), 1, "only this pool changes over")
                    self.assertIn(f"SCHEDULER_ROLE: {pool}\n", service)
                    self.assertEqual(self.example[setting], "")
        # Both images carry the release's commit, so a release brings, checks and records the Rust one like the others.
        self.assertIn('publish waterflex-scheduler-rs scheduler-rs/Dockerfile "$rust" .', self.workflow)
        self.assertIn('obtain "$rust_pool" "waterflex-scheduler-rs:$rust" "$rust"', self.script)
        self.assertIn('"waterflex-scheduler-rs:$rust"', read("infra/ship-images.sh"))
        self.assertIn('"waterflex-scheduler-rs:$rust"', read("infra/deploy-vm.ps1"))
        self.assertIn('"waterflex-scheduler-rs:$scheduler_revision"', read("infra/vm-perf/vm-stage.sh"))
        # A failed build of it leaves every image a VM on Java needs already published.
        self.assertGreater(self.workflow.index("publish waterflex-scheduler-rs"), self.workflow.index('publish "waterflex-scheduler-$name"'))
        self.assertIn("[[ $rust != none ]]", self.workflow)

    def test_the_routing_tag_follows_everything_its_image_is_built_from(self):
        # A source the script missed would leave a changed routing build under an old tag, which the VM then reuses.
        dockerfile = read("routing-service/Dockerfile")
        build = dockerfile[:dockerfile.rindex("\nFROM ")]
        sources = [line.split()[1:-1] for line in build.splitlines() if line.startswith("COPY ") and "--from" not in line]
        paths = re.search(r'routing=\$\(git log -1 --format=%h --abbrev=12 "\$commit" -- (.*)\)', self.revisions)
        self.assertIsNotNone(paths)
        listed = paths.group(1).split()
        for source in [path for group in sources for path in group]:
            with self.subTest(source=source):
                self.assertTrue(any(source == path or source.startswith(path + "/") for path in listed), listed)

    def test_a_release_is_a_published_annotated_tag_on_main(self):
        self.assertIn(r"[[ $tag =~ ^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[0-9]+$ ]]", self.script)
        self.assertIn('[[ -z $(git status --porcelain -- . ":(exclude)$env_file") ]]', self.script)
        self.assertIn('git cat-file -t "refs/tags/$tag"', self.script)
        self.assertIn('git ls-remote "$remote" "refs/tags/$tag"', self.script)
        self.assertIn('git merge-base --is-ancestor "$tag^{commit}" "$main_commit"', self.script)
        self.assertIn("deploy/vm/releases.log", read(".gitignore"))

    def test_every_image_name_comes_from_one_script(self):
        # Four places name the images; one that computed them differently would look for an image CI never pushed.
        for caller in ["infra/release-vm.sh", "infra/ship-images.sh", "infra/deploy-vm.ps1", ".github/workflows/images.yml"]:
            with self.subTest(caller=caller):
                text = read(caller)
                self.assertIn("infra/image-revisions.sh", text)
                self.assertNotIn("--abbrev=12", text, "only infra/image-revisions.sh lists routing's inputs")

    def test_the_release_script_is_read_whole_before_it_checks_out_the_tag(self):
        # The checkout replaces the running file; bash reads a script as it goes unless the body is one function.
        self.assertIn("\nmain() {\n", self.script)
        self.assertTrue(self.script.rstrip().endswith('main "$@"'))
        self.assertLess(self.script.index("bash infra/image-revisions.sh"), self.script.index("checkout --quiet --detach"),
                        "the revisions come from the running checkout, so a rollback to an older tag gets them too")
        for line in self.script.splitlines():
            if line and not line.startswith(("#", " ", "}", "set -euo pipefail", "main() {", 'main "$@"')):
                self.fail(f"a command outside main: {line}")

    def test_the_vm_pulls_images_and_never_builds_them_by_default(self):
        self.assertIn('docker pull --quiet "$registry/$image"', self.script)
        self.assertIn('docker tag "$registry/$image" "$image"', self.script)
        self.assertIn("${RELEASE_BUILD_ON_VM:-0} == 1", self.script)
        # Whatever brought the image, its label must name the commit before anything runs it.
        self.assertLess(self.script.index("docker pull --quiet"), self.script.index('[[ $built == "$commit" ]]'))
        self.assertIn('"${sources[*]}" >> "$log"', self.script, "the release log records where each image came from")

    def test_the_images_workflow_never_runs_pull_request_code_with_a_write_token(self):
        on = self.workflow[self.workflow.index("\non:"):self.workflow.index("\npermissions:")]
        self.assertNotIn("pull_request", on)
        self.assertIn("workflows: [CI]", on)
        self.assertIn("branches: [main]", on)
        self.assertIn("workflow_dispatch:", on)
        self.assertIn("\npermissions:\n  contents: read\n", self.workflow)
        self.assertEqual(self.workflow.count("packages: write"), 1)
        self.assertIn("github.event.workflow_run.conclusion == 'success'", self.workflow)
        self.assertIn("github.event.workflow_run.head_repository.full_name == github.repository", self.workflow)
        self.assertIn("persist-credentials: false", self.workflow)
        self.assertIn("fetch-depth: 0", self.workflow, "the routing tag is a commit from history")

    def test_the_images_workflow_builds_only_what_an_older_commit_names(self):
        # The workflow is the newest one on main and the script that names the images is the commit's own, so one from
        # before an image was published names fewer. A commit built on request, for a rollback say, must not fail on it.
        shell = bash()
        if shell is None:
            self.skipTest("no bash")
        step = self.workflow[self.workflow.index("- name: Build, check and push each image not yet in GHCR"):]
        block = re.search(r"\n( +)run: \|\n((?:\1  .*\n|\n)+)", step)
        self.assertIsNotNone(block, "the step's script")
        # A Mac's bash is too old to put a name in lower case.
        build = textwrap.dedent(block[2]).replace("${OWNER,,}", "$OWNER")
        # Nothing is in the registry yet, and an image says that it was built from the commit in its tag.
        stand_ins = """
            docker() {
              case "$1 $2" in
                "manifest inspect") return 1 ;;
                "image inspect") echo "${5##*:}" ;;
                "push --quiet") echo "${3#ghcr.io/owner/waterflex-scheduler-}" >> pushed ;;
              esac
            }
            git() { echo HEAD; }
            """
        both = ["engine:aaaaaaaaaaaa", "routing:bbbbbbbbbbbb"]
        vendored = [f"{name}:cccccccccccc" for name in VENDORED]
        for names, images in [("aaaaaaaaaaaa bbbbbbbbbbbb", both), ("aaaaaaaaaaaa bbbbbbbbbbbb cccccccccccc", both + vendored),
                              ("aaaaaaaaaaaa bbbbbbbbbbbb none none", both),
                              ("aaaaaaaaaaaa bbbbbbbbbbbb cccccccccccc aaaaaaaaaaaa", both + vendored + ["rs:aaaaaaaaaaaa"])]:
            with self.subTest(names=names), tempfile.TemporaryDirectory() as folder:
                checkout = Path(folder)
                (checkout / "infra").mkdir()
                (checkout / "infra/image-revisions.sh").write_text(f"echo {names}\n", encoding="utf-8", newline="\n")
                run = subprocess.run([shell, "-c", textwrap.dedent(stand_ins) + build], cwd=checkout, capture_output=True, text=True,
                                     env=dict(os.environ, OWNER="owner", GITHUB_STEP_SUMMARY=str(checkout / "summary").replace("\\", "/")))
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual((checkout / "pushed").read_text(encoding="utf-8").split(), images)

    def test_a_replica_serves_the_release_from_the_env_file(self):
        # An image is built per commit before any tag exists, so the release name cannot come from the image.
        runtime = self.compose[self.compose.index("x-scheduler-runtime:"):self.compose.index("x-scheduler-replica:")]
        self.assertIn("SCHEDULER_RELEASE: ${SCHEDULER_RELEASE:-dev}", runtime)
        self.assertIn("--build-arg RELEASE=unreleased", self.workflow)

    def test_image_revisions_names_a_commit_or_nothing(self):
        shell = bash()
        if shell is None:
            self.skipTest("no bash")
        shallow = subprocess.run(["git", "rev-parse", "--is-shallow-repository"], cwd=ROOT, capture_output=True, text=True)
        if shallow.stdout.strip() != "false":
            self.skipTest("a shallow clone has no history for the routing tag")
        head = subprocess.run([shell, "infra/image-revisions.sh", "HEAD"], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(head.returncode, 0, head.stderr)
        engine, routing, vendor, rust = head.stdout.split()
        self.assertRegex(engine, REVISION)
        self.assertRegex(routing, REVISION)
        self.assertRegex(vendor, r"^([0-9a-f]{12}|none)$")
        self.assertIn(rust, [engine, "none"])
        missing = subprocess.run([shell, "infra/image-revisions.sh", "no-such-ref"], cwd=ROOT, capture_output=True, text=True)
        self.assertNotEqual(missing.returncode, 0)
        self.assertEqual(missing.stdout, "", "a failure prints no image names")

    def test_a_tag_is_none_before_its_image_and_then_follows_it(self):
        # A rollback to a release older than infra/images or the Rust scheduler's image must still be named, and a release
        # that leaves the third-party images alone must keep their tag, or the VM would restart its database for nothing.
        shell = bash()
        if shell is None:
            self.skipTest("no bash")
        with tempfile.TemporaryDirectory() as folder:
            clone = Path(folder)

            def git(*arguments):
                run = subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
                                      "-c", "core.hooksPath=/dev/null", *arguments], cwd=clone, capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stderr)
                return run.stdout.strip()

            def commit(relative, content):
                (clone / relative).parent.mkdir(parents=True, exist_ok=True)
                (clone / relative).write_text(content, encoding="utf-8", newline="\n")
                git("add", "--all")
                git("commit", "--quiet", "-m", relative)
                return git("rev-parse", "--short=12", "HEAD")

            def names(ref):
                run = subprocess.run([shell, "infra/image-revisions.sh", ref], cwd=clone, capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stderr)
                return run.stdout.split()

            git("init", "--quiet")
            (clone / "infra").mkdir()
            shutil.copy(ROOT / "infra/image-revisions.sh", clone / "infra/image-revisions.sh")
            routing = commit("routing-service/Dockerfile", "FROM scratch\n")
            self.assertEqual(names("HEAD"), [routing, routing, "none", "none"])
            images = commit("infra/images/nginx/Dockerfile", "FROM scratch\n")
            self.assertEqual(names("HEAD"), [images, routing, images, "none"])
            rust = commit("scheduler-rs/Dockerfile", "FROM scratch\n")
            self.assertEqual(names("HEAD"), [rust, routing, images, rust])
            later = commit("README.md", "later\n")
            self.assertEqual(names("HEAD"), [later, routing, images, later])
            self.assertEqual(names(routing), [routing, routing, "none", "none"])

    def test_a_test_stage_refuses_a_malformed_commit(self):
        shell = bash()
        if shell is None:
            self.skipTest("no bash")
        with tempfile.TemporaryDirectory() as home:
            (Path(home) / "live.env").write_text("# a stand-in for deploy/vm/.env\n", encoding="utf-8")
            env = dict(os.environ, PERF_HOME=home, CHECKOUT=str(ROOT), LIVE_ENV=str(Path(home) / "live.env"),
                       LIVE_COMPOSE_FILES=str(ROOT / "deploy" / "vm" / "docker-compose.yml").replace("\\", "/"))
            for setting in ["SCHEDULER_REVISION=main", "ROUTING_REVISION=ABCDEF123456", "VENDOR_REVISION=none", "SCHEDULER_REVISION=8acf5d1b51c", "SCHEDULER_IMAGE=x",
                            "SCHEDULER_DAILY_ENGINE=java", "SCHEDULER_BOOKING_ENGINE=java", "SCHEDULER_ADMIN_ENGINE=rs"]:
                with self.subTest(setting=setting):
                    run = subprocess.run([shell, "infra/vm-perf/vm-stage.sh", "probe", setting], cwd=ROOT, env=env,
                                         capture_output=True, text=True)
                    self.assertNotEqual(run.returncode, 0)
                    self.assertRegex(run.stderr + run.stdout, r"12-character commit|may not set|is rs \(the Rust scheduler\) or empty")
                    self.assertEqual(list(Path(home).glob("stages/*")), [], "nothing was written for a refused stage")
            if not measures_free_space(shell):
                self.skipTest("the rest needs the VM's df")
            # A well-formed commit passes and goes on to fetch its image, which a registry that cannot exist refuses.
            env["SCHEDULER_IMAGE_REGISTRY"] = "registry.invalid/none"
            run = subprocess.run([shell, "infra/vm-perf/vm-stage.sh", "probe", "SCHEDULER_REVISION=8acf5d1b51cc"], cwd=ROOT, env=env,
                                 capture_output=True, text=True)
            self.assertNotEqual(run.returncode, 0)
            self.assertNotIn("12-character", run.stderr + run.stdout)
            self.assertRegex(run.stderr + run.stdout, r"waterflex-scheduler-engine:8acf5d1b51cc|GB free")
            self.assertEqual(list(Path(home).glob("stages/*")), [], "nothing was written for a stage whose image is missing")

    def test_a_test_stage_brings_the_image_its_pools_run(self):
        # Without it the stage would start the other scheduler, or none, and its readings would be about the wrong one.
        shell = bash()
        if shell is None or not measures_free_space(shell):
            self.skipTest("no bash, or not the VM's df")
        compose = ROOT / "deploy" / "vm" / "docker-compose.yml"
        rust, live, pinned = "waterflex-scheduler-rs:", "111111111111", "222222222222"
        with tempfile.TemporaryDirectory() as home:
            older = Path(home) / "older.yml"
            # The first release with the Rust scheduler had a setting for the daily pool only.
            older.write_text(compose.read_text(encoding="utf-8").replace("SCHEDULER_BOOKING_ENGINE", "UNKNOWN"), encoding="utf-8")
            cases = [("SCHEDULER_DAILY_ENGINE=", compose, "SCHEDULER_DAILY_ENGINE=rs", f"{rust}{live} is not on the VM"),
                     ("SCHEDULER_DAILY_ENGINE='rs' # since June", compose, "SCHEDULER_DAILY_CPUS=2", f"{rust}{live} is not on the VM"),
                     ("SCHEDULER_BOOKING_ENGINE=rs", compose, "SCHEDULER_DAILY_ENGINE=", f"{rust}{live} is not on the VM"),
                     ("SCHEDULER_DAILY_ENGINE=rs", compose, f"SCHEDULER_REVISION={pinned}", f"waterflex-scheduler-engine:{pinned} is not on the VM"),
                     ("", older, "SCHEDULER_DAILY_ENGINE=rs", f"{rust}{live} is not on the VM"),
                     ("", older, "SCHEDULER_BOOKING_ENGINE=rs", "cannot run the Rust scheduler there (SCHEDULER_BOOKING_ENGINE)")]
            for setting, file, asked, said in cases:
                with self.subTest(live=setting, asked=asked):
                    (Path(home) / "live.env").write_text(f"SCHEDULER_REVISION={live}\n{setting}\n", encoding="utf-8")
                    env = dict(os.environ, PERF_HOME=home, CHECKOUT=str(ROOT), LIVE_ENV=str(Path(home) / "live.env"),
                               LIVE_COMPOSE_FILES=str(file).replace("\\", "/"), SCHEDULER_IMAGE_REGISTRY="registry.invalid/none")
                    run = subprocess.run([shell, "infra/vm-perf/vm-stage.sh", "probe", asked], cwd=ROOT, env=env, capture_output=True, text=True)
                    self.assertNotEqual(run.returncode, 0)
                    self.assertRegex(run.stderr + run.stdout, rf"{re.escape(said)}|GB free")

    def test_a_release_with_no_lost_migrations_passes_the_migration_check(self):
        # 2026-11-25: the first -Release dry run stopped on "The property 'Count' cannot be found", because PowerShell
        # returns a function's empty list as $null. This runs deploy-vm.ps1's own assignment and check, under its strict
        # mode, for two commits with the same migrations.
        shell = shutil.which("pwsh") or shutil.which("powershell")
        if shell is None:
            self.skipTest("no PowerShell")
        probe = r"""
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($args[0], [ref]$null, [ref]$null)
foreach ($function in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
        $n.Name -in 'Invoke-Git', 'Get-MigrationLoss' }, $true)) { . ([scriptblock]::Create($function.Extent.Text)) }
$assignment = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and
        $n.Extent.Text -match 'Get-MigrationLoss' }, $true)
$repo = $args[1]; $migrations = 'scheduler-service/src/main/resources/db/migration'; $live = 'HEAD'; $Release = 'HEAD'
. ([scriptblock]::Create($assignment.Extent.Text))
"lost=$($lost.Count)"
"""
        run = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-Command", "& { " + probe + " }",
                              str(ROOT / "infra" / "deploy-vm.ps1"), str(ROOT)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr + run.stdout)
        self.assertIn("lost=0", run.stdout)

    def test_scripts_run_in_linux_from_any_clone(self):
        attributes = read(".gitattributes")
        self.assertRegex(attributes, r"(?m)^/mvnw text eol=lf$")
        self.assertRegex(attributes, r"(?m)^\*\.sh text eol=lf$")


if __name__ == "__main__":
    unittest.main()
