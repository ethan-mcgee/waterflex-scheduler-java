"""Choose the CI jobs a pull request needs from the files it changes; every other run gets all of them.

The `changes` job of .github/workflows/ci.yml runs this first. A push to main, and a run started by hand, checks the
whole stack, so a pull request only decides how soon a break is found, never whether. Two jobs are not chosen here and
always run: "Infrastructure and evidence", whose tests read files from the whole repository, and "Public API
compatibility", which takes seconds.
"""
import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

# The output each chosen job reads (`needs.changes.outputs.<name>`), and what it stands for in the run's summary.
JOBS = {
    "java": "Java build and tests",
    "portal": "Portal checks",
    "image": "Portal image",
    "integration": "Database and core workflows",
    "vm": "VM stack over HTTPS",
    "browser": "Browser regressions",
}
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
    (".dockerignore", ("vm",)),
    ("calculation-engine/**", ("java", "integration", "vm")),
    ("scheduler-service/Dockerfile", ("vm",)),
    ("scheduler-service/src/test/**", ("java", "integration")),
    # The portal's openapi-v1.test.ts compares the contract with the scheduler's sources.
    ("scheduler-service/src/main/**", ("java", "integration", "vm", "portal")),
    ("scheduler-service/pom.xml", ("java", "integration", "vm")),
    # The scheduler image's build reads the router's POM; no job here builds the router's own image.
    ("routing-service/pom.xml", ("java", "vm")),
    ("routing-service/Dockerfile", NOTHING_MORE),
    ("routing-service/src/**", ("java",)),
    ("campaign-benchmark/**", ("java",)),
    ("experiments/**", ("java",)),
    ("run_experiment.py", NOTHING_MORE),
    # The contract is held against the Java types, the portal's calls and a running scheduler.
    ("docs/api/**", ("java", "portal", "integration")),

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
    ("deploy/**", ("vm",)),
    ("infra/images/postgres/**", ("vm", "image")),
    ("infra/images/**", ("vm",)),
    ("infra/check-vm-stack.sh", ("vm",)),
    ("infra/image-revisions.sh", ("vm",)),

    # The conformance kit runs against the scheduler and the VM's stack, and its unit tests are among the portal's.
    ("infra/host-conformance/**", ("portal", "integration", "vm")),
    ("infra/fixture-routing.mjs", ("portal", "integration", "vm")),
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


def changed_paths(repository="."):
    """The files a pull request changes, from the merge commit GitHub checks out for it.

    Its first parent is main without the pull request, so the difference is exactly what merging would bring. A file
    that moved is listed under both names. None when the commit is not a merge, which leaves nothing to compare with.
    """
    def git(*arguments):
        return subprocess.run(["git", "-C", str(repository), *arguments], check=True, capture_output=True, text=True, encoding="utf-8").stdout

    if len(git("rev-list", "--parents", "--max-count=1", "HEAD").split()) != 3:
        return None
    return [path for path in git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD").split("\0") if path]


def summary(chosen, reason):
    """The choice as Markdown, for the run's summary page."""
    lines = [f"### Checks for this run\n\n{reason}\n"]
    lines += [f"- **{label}:** {'runs' if name in chosen else 'skipped, nothing it checks changed'}." for name, label in JOBS.items()]
    return "\n".join(lines) + "\n"


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--event", required=True, help="the event that started the run (github.event_name)")
    options = parser.parse_args(arguments)
    paths = changed_paths() if options.event == "pull_request" else None
    if paths is None:
        chosen = set(EVERYTHING)
        reason = f"Everything runs: the run was started by `{options.event}`, not by a pull request's merge commit."
    else:
        chosen = jobs_for(paths)
        reason = f"Chosen from the {len(paths)} files this pull request changes (infra/ci_scope.py)."
        for path in paths:
            rule = rule_for(path)
            print(f"{path}: {'no rule names it, so everything runs' if rule is None else ', '.join(rule[1]) or 'nothing more'}")
    outputs = "".join(f"{name}={'true' if name in chosen else 'false'}\n" for name in JOBS)
    print(outputs, end="")
    for variable, text in (("GITHUB_OUTPUT", outputs), ("GITHUB_STEP_SUMMARY", summary(chosen, reason))):
        if variable in os.environ:
            with Path(os.environ[variable]).open("a", encoding="utf-8") as file:
                file.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
