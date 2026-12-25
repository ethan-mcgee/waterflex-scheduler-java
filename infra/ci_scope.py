"""Choose the CI jobs a run needs, so that every merge is checked by the whole stack and nothing is checked twice.

The `changes` job of .github/workflows/ci.yml runs this first. A pull request runs the jobs that check the files it
changes. The push that merges it runs the rest: when main has exactly the files the pull request's checks saw, the jobs
that passed there are left out. In any doubt, and in a run started by hand, everything runs.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

# Each name is an output that jobs read (`needs.changes.outputs.<name>`), with the jobs' name in the workflow. A job in
# parts adds its part in brackets.
# Every pull request runs these: tests that read files from the whole repository, and a check that takes seconds.
ALWAYS = {
    "evidence": "Infrastructure and evidence",
    "api": "Public API compatibility",
}
# A pull request runs these for the files it changes.
JOBS = {
    "java": "Java build and tests",
    "engine": "Rust engine",
    "portal": "Portal checks",
    "image": "Portal image",
    "integration": "Database and core workflows",
    "vm": "VM stack over HTTPS",
    "pool": "Rust daily pool over HTTPS",
    "browser": "Browser regressions",
}
LABELS = {**ALWAYS, **JOBS}
EVERYTHING = tuple(JOBS)
NOTHING_MORE = ()

# The first rule a path matches decides: `*` is any name in one folder, `**` anything below. A path no rule names runs
# everything, so a new folder is checked in full until someone says what it affects.
RULES = (
    # What chooses the jobs, or runs in every one of them.
    (".github/workflows/ci.yml", EVERYTHING),
    ("infra/ci_scope.py", EVERYTHING),
    ("infra/summarize-tests.py", EVERYTHING),
    # Text, and settings of other workflows and tools; actionlint and the evidence tests read these in every run.
    ("**.md", NOTHING_MORE),
    (".github/**", NOTHING_MORE),
    (".gitignore", NOTHING_MORE),
    (".grype.yaml", NOTHING_MORE),
    (".vscode/**", NOTHING_MORE),

    # The Java build. The VM's scheduler image is built from the same files.
    ("pom.xml", ("java", "integration", "vm")),
    ("mvnw", ("java", "integration", "vm")),
    ("mvnw.cmd", NOTHING_MORE),
    (".mvn/**", ("java", "integration", "vm")),
    (".settings/**", ("java", "integration", "vm")),
    (".dockerignore", ("vm", "pool")),
    ("calculation-engine/**", ("java", "integration", "vm")),
    ("scheduler-service/Dockerfile", ("vm",)),
    ("scheduler-service/src/test/**", ("java", "integration")),
    # The Rust service knows each migration by its checksum, and its tests run them.
    ("scheduler-service/src/main/resources/db/migration/**", ("java", "engine", "integration", "vm", "pool", "portal")),
    # The portal's openapi-v1.test.ts compares the contract with the scheduler's sources. The Rust service finishes what
    # the Java one queued and stores proposals that the Java one commits.
    ("scheduler-service/src/main/**", ("java", "integration", "vm", "pool", "portal")),
    ("scheduler-service/pom.xml", ("java", "integration", "vm")),
    # The scheduler image's build reads the router's POM; no job here builds the router's own image.
    ("routing-service/pom.xml", ("java", "vm")),
    ("routing-service/Dockerfile", NOTHING_MORE),
    ("routing-service/src/**", ("java",)),
    ("campaign-benchmark/**", ("java",)),
    ("experiments/**", ("java",)),
    ("run_experiment.py", NOTHING_MORE),

    # The Rust scheduler. Both sides test the fixtures: Java that they are what it says, Rust that it says the same.
    ("scheduler-rs/fixtures/**", ("java", "engine")),
    ("scheduler-rs/crates/*/tests/**", ("engine",)),
    ("scheduler-rs/**", ("engine", "pool")),

    # The contract is held against the Java types, the Rust service's version, the portal's calls and a running scheduler.
    ("docs/api/**", ("java", "engine", "portal", "integration")),

    # The portal. Its pages share one shell and web/lib, so a change to any page runs the whole browser suite.
    ("web/Dockerfile", ("image",)),
    ("web/.dockerignore", ("image",)),
    ("web/docker/**", ("image",)),
    ("web/**.test.ts", ("portal",)),
    ("web/timing/**", ("portal",)),
    ("web/playwright.timing.config.ts", ("portal",)),
    ("web/package.json", ("portal", "browser", "integration", "image")),
    ("web/package-lock.json", ("portal", "browser", "integration", "image")),
    ("web/next.config.js", ("portal", "browser", "integration", "image")),
    ("web/tsconfig.json", ("portal", "browser", "integration", "image")),
    ("web/prisma.config.ts", ("portal", "browser", "integration", "image")),
    ("web/prisma/**", ("portal", "browser", "integration", "image")),
    ("web/scripts/**", ("portal", "browser", "integration", "image")),
    # The smokes of "Database and core workflows" call these directly.
    ("web/lib/**", ("portal", "browser", "integration")),
    ("web/app/api/**", ("portal", "browser", "integration")),
    ("web/**", ("portal", "browser")),
    ("docker-compose*.yml", ("image",)),
    ("infra/check-web-image.sh", ("image",)),

    # The scheduler VM.
    ("deploy/**", ("vm", "pool")),
    ("infra/images/postgres/**", ("vm", "pool", "image")),
    ("infra/images/**", ("vm", "pool")),
    ("infra/check-vm-stack.sh", ("vm", "pool")),
    ("infra/image-revisions.sh", ("vm", "pool")),

    # The conformance kit runs against the scheduler and the VM's stack, and its unit tests are among the portal's.
    ("infra/host-conformance/**", ("portal", "integration", "vm", "pool")),
    ("infra/fixture-routing.mjs", ("portal", "integration", "vm", "pool")),
    ("infra/run-check.mjs", ("integration",)),
    # Tools and studies, which only "Infrastructure and evidence" tests. A new folder here is not named, so it runs all.
    ("infra/*", NOTHING_MORE),
    ("infra/local-proxy/**", NOTHING_MORE),
    ("infra/map-import/**", NOTHING_MORE),
    ("infra/openapi-compat/**", NOTHING_MORE),
    ("infra/test-fixtures/**", NOTHING_MORE),
    ("infra/vm-perf/**", NOTHING_MORE),
)


def _expression(pattern):
    """The pattern as a regular expression over a whole path."""
    wildcards = {"**": ".*", "*": "[^/]*"}
    return re.compile("".join(wildcards.get(piece, re.escape(piece)) for piece in re.split(r"(\*\*|\*)", pattern)))


_COMPILED = tuple((pattern, _expression(pattern), jobs) for pattern, jobs in RULES)


def rule_for(path):
    """The first rule a path matches, as (pattern, jobs), or None when no rule names it."""
    return next(((pattern, jobs) for pattern, expression, jobs in _COMPILED if expression.fullmatch(path)), None)


def jobs_for(paths):
    """The jobs that check these files: all of them when a path is unknown, or when there is no path to judge by."""
    if not paths:
        return set(EVERYTHING)
    chosen = set()
    for path in paths:
        rule = rule_for(path)
        chosen.update(EVERYTHING if rule is None else rule[1])
    return chosen


def _git(repository, *arguments):
    return subprocess.run(["git", "-C", str(repository), *arguments], check=True, capture_output=True, text=True, encoding="utf-8").stdout


def _parents(repository):
    return _git(repository, "rev-list", "--parents", "--max-count=1", "HEAD").split()[1:]


def changed_paths(repository="."):
    """The files a pull request changes, from the merge commit GitHub checks out for it.

    Its first parent is main without the pull request, so the difference is exactly what merging would bring. A file
    that moved is listed under both names. None when the commit is not a merge, which leaves nothing to compare with.
    """
    if len(_parents(repository)) != 2:
        return None
    return [path for path in _git(repository, "diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD").split("\0") if path]


def merged_head(repository="."):
    """The last commit of the pull request that HEAD merges, when its checks saw exactly the files HEAD has; else None.

    GitHub checks a pull request as its merge into main. When the branch already holds all of main, that merge has the
    branch's own files, and so has the real one, unless someone changed it by hand.
    """
    parents = _parents(repository)
    if len(parents) != 2:
        return None
    before, head = parents
    holds_main = subprocess.run(["git", "-C", str(repository), "merge-base", "--is-ancestor", before, head], capture_output=True)
    if holds_main.returncode != 0 or _git(repository, "rev-parse", "HEAD^{tree}") != _git(repository, "rev-parse", f"{head}^{{tree}}"):
        return None
    return head


def github(path):
    """What GitHub's API answers, asked through the runner's own `gh` (GH_TOKEN)."""
    answer = subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return json.loads(answer.stdout)


def passed_before_merging(head, project):
    """The jobs that passed in the pull request's latest run on this commit, and the run's id.

    Only a run that passed as a whole counts, and only a job whose every part passed: one that was left out did not run.
    """
    runs = github(f"repos/{project}/actions/workflows/ci.yml/runs?event=pull_request&head_sha={head}&per_page=1")["workflow_runs"]
    if not runs or runs[0]["head_sha"] != head or runs[0]["conclusion"] != "success":
        return set(), None
    run = int(runs[0]["id"])
    results = [(job["name"], job["conclusion"]) for job in github(f"repos/{project}/actions/runs/{run}/jobs?per_page=100")["jobs"]]
    passed = set()
    for name, label in LABELS.items():
        parts = [conclusion for job, conclusion in results if job == label or job.startswith(f"{label} (")]
        if parts and all(conclusion == "success" for conclusion in parts):
            passed.add(name)
    return passed, run


def choose_after_merging(repository="."):
    """The jobs a push to main still needs, and why."""
    everything = set(LABELS)
    head = merged_head(repository)
    if head is None:
        return everything, "Everything runs: main does not have exactly the files of one merged pull request."
    try:
        passed, run = passed_before_merging(head, os.environ["GITHUB_REPOSITORY"])
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as problem:
        # Not knowing costs minutes, never a check.
        print(f"::warning::The pull request's checks could not be read, so everything runs: {type(problem).__name__}")
        return everything, "Everything runs: the pull request's checks could not be read."
    if run is None:
        return everything, f"Everything runs: no pull request run passed on {head[:7]}, the commit this push merges."
    return everything - passed, f"Main has exactly the files that run {run} of the pull request checked, so only what it left out runs."


def summary(chosen, reason, left_out):
    """The choice as Markdown, for the run's summary page."""
    lines = [f"### Checks for this run\n\n{reason}\n"]
    lines += [f"- **{label}:** {'runs' if name in chosen else f'skipped, {left_out}'}." for name, label in LABELS.items()]
    return "\n".join(lines) + "\n"


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--event", required=True, help="the event that started the run (github.event_name)")
    options = parser.parse_args(arguments)
    left_out = "nothing it checks changed"
    paths = changed_paths() if options.event == "pull_request" else None
    if options.event == "push":
        chosen, reason = choose_after_merging()
        left_out = "passed in the pull request"
    elif paths is None:
        chosen = set(LABELS)
        reason = f"Everything runs: the run was started by `{options.event}`, not by a pull request's merge commit."
    else:
        chosen = set(ALWAYS) | jobs_for(paths)
        reason = f"Chosen from the {len(paths)} files this pull request changes (infra/ci_scope.py)."
        for path in paths:
            rule = rule_for(path)
            print(f"{path}: {'no rule names it, so everything runs' if rule is None else ', '.join(rule[1]) or 'nothing more'}")
    outputs = "".join(f"{name}={'true' if name in chosen else 'false'}\n" for name in LABELS)
    print(reason)
    print(outputs, end="")
    for variable, text in (("GITHUB_OUTPUT", outputs), ("GITHUB_STEP_SUMMARY", summary(chosen, reason, left_out))):
        if variable in os.environ:
            with Path(os.environ[variable]).open("a", encoding="utf-8") as file:
                file.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
