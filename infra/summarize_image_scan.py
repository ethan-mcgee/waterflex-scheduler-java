"""Turn one image's Grype report into a run summary, and fail when a finding has a published fix.

    python3 infra/summarize_image_scan.py <image name> <grype.json>

A finding with a fix, of any severity, exits 1: there is something to do about it (docs/operations-runbook.md, "The weekly
image scan"). One without a fix is listed and does not fail. A missing or malformed report fails too, so a scan that never
ran cannot pass for a clean image. The Markdown goes to $GITHUB_STEP_SUMMARY when it is set, and to standard output.
"""
import json
import os
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path


SEVERITIES = ["Critical", "High", "Medium", "Low", "Negligible", "Unknown"]
# Grype's fix states. An unknown state is refused rather than taken for "no fix".
FIX_STATES = {"fixed", "not-fixed", "wont-fix", "unknown", ""}


class ReportError(ValueError):
    """The report is not one this script can judge an image by."""


@dataclass(frozen=True, order=True)
class Finding:
    rank: int
    identifier: str
    package: str
    version: str
    severity: str
    fixed_in: tuple[str, ...]
    fixable: bool


def text(value, where):
    if not isinstance(value, str) or not value:
        raise ReportError(f"{where} is not a non-empty string")
    return value


def member(value, key, kind, where):
    if not isinstance(value, dict) or not isinstance(value.get(key), kind):
        raise ReportError(f"{where}.{key} is missing or not a {kind.__name__}")
    return value[key]


def finding(match, where):
    vulnerability = member(match, "vulnerability", dict, where)
    artifact = member(match, "artifact", dict, where)
    fix = member(vulnerability, "fix", dict, f"{where}.vulnerability")
    state = member(fix, "state", str, f"{where}.vulnerability.fix")
    if state not in FIX_STATES:
        raise ReportError(f"{where} has the unknown fix state '{state}'")
    severity = text(vulnerability.get("severity"), f"{where} severity")
    if severity not in SEVERITIES:
        raise ReportError(f"{where} has the unknown severity '{severity}'")
    # Grype writes null for no versions.
    versions = fix.get("versions") or []
    if not isinstance(versions, list) or not all(isinstance(version, str) for version in versions):
        raise ReportError(f"{where} has fix versions that are not a list of strings")
    return Finding(SEVERITIES.index(severity), text(vulnerability.get("id"), f"{where} id"),
                   text(artifact.get("name"), f"{where} package"), text(artifact.get("version"), f"{where} version"),
                   severity, tuple(versions), state == "fixed")


def findings(report):
    """The report's distinct findings, most severe first."""
    matches = member(report, "matches", list, "report")
    # What was scanned: a report on nothing also has no matches.
    member(report, "source", dict, "report")
    return sorted({finding(match, f"matches[{index}]") for index, match in enumerate(matches)})


def cell(value):
    return value.replace("|", "\\|").replace("\n", " ")


def table(rows):
    lines = ["| Severity | Finding | Package | Installed | Fixed in |", "| --- | --- | --- | --- | --- |"]
    for row in rows:
        fixed = ", ".join(row.fixed_in) if row.fixed_in else ("not stated" if row.fixable else "n/a")
        lines.append(f"| {row.severity} | {cell(row.identifier)} | {cell(row.package)} | {cell(row.version)} | {cell(fixed)} |")
    return lines


def counts(rows):
    by_severity = Counter(row.severity for row in rows)
    return ", ".join(f"{by_severity[severity]} {severity.lower()}" for severity in SEVERITIES if by_severity[severity])


def summary(image, rows):
    fixable = [row for row in rows if row.fixable]
    waiting = [row for row in rows if not row.fixable]
    lines = [f"### {image}", ""]
    if fixable:
        lines += [f"**{len(fixable)} finding(s) have a fix: {counts(fixable)}.** The operations runbook says what to do "
                  "(\"The weekly image scan\").", "", *table(fixable), ""]
    else:
        lines += ["No finding has a fix to take.", ""]
    if waiting:
        # Folded: a base image can carry hundreds, and nothing can be done about them yet.
        lines += [f"<details><summary>{len(waiting)} without a fix yet: {counts(waiting)}</summary>", "", *table(waiting), "", "</details>", ""]
    return "\n".join(lines), bool(fixable)


def main(arguments):
    if len(arguments) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    image, path = arguments[0], Path(arguments[1])
    try:
        rows = findings(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, ReportError) as error:
        markdown, failed = f"### {image}\n\n**No usable scan report:** {error}\n", True
    else:
        markdown, failed = summary(image, rows)
    print(markdown)
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    if target:
        with open(target, "a", encoding="utf-8") as stream:
            stream.write(markdown + "\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
