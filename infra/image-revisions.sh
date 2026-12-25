#!/usr/bin/env bash
# Prints the four image tags of a commit, separated by spaces: the scheduler image's (the commit itself), the routing
# image's (the last commit at or before it that changed what routing-service/Dockerfile builds from, so a release that
# leaves routing alone reuses its image and the VM does not reload the road graph), the one the patched third-party
# images share (the last commit that changed infra/images, so a release that leaves them alone does not restart the
# database or the proxy), and the Rust scheduler image's (the commit itself, like the scheduler image's). The third is
# "none" for a commit older than infra/images, whose stack runs the upstream images, and the fourth for a commit older
# than scheduler-rs/Dockerfile.
#
#   bash infra/image-revisions.sh [<commit, tag or branch; default HEAD>]
#
# infra/release-vm.sh, infra/ship-images.sh, infra/deploy-vm.ps1 and .github/workflows/images.yml all name images with
# it, so they can never disagree (infra/test_release.py checks that none computes them another way). It reads only git
# history, never the working tree, so it answers for any commit, including a tag older than this script.
set -euo pipefail

fail() { echo "image-revisions: $*" >&2; exit 1; }

ref=${1:-HEAD}
cd "$(dirname "$0")/.."
[[ $(git rev-parse --is-shallow-repository) == false ]] || fail "a shallow clone cannot find the routing image's commit; fetch the full history"
commit=$(git rev-parse --verify --quiet "$ref^{commit}") || fail "no commit '$ref'"
engine=$(git rev-parse --short=12 "$commit")
# What routing-service/Dockerfile copies into its build (infra/test_release.py checks this list against it).
routing=$(git log -1 --format=%h --abbrev=12 "$commit" -- .mvn mvnw pom.xml scheduler-service/pom.xml calculation-engine/pom.xml routing-service)
[[ $engine =~ ^[0-9a-f]{12}$ ]] || fail "unexpected scheduler revision '$engine' for $ref"
[[ $routing =~ ^[0-9a-f]{12}$ ]] || fail "unexpected routing revision '$routing' for $ref"
vendor=$(git log -1 --format=%h --abbrev=12 "$commit" -- infra/images)
vendor=${vendor:-none}
[[ $vendor =~ ^([0-9a-f]{12}|none)$ ]] || fail "unexpected third-party revision '$vendor' for $ref"
rust=none
if git cat-file -e "$commit:scheduler-rs/Dockerfile" 2> /dev/null; then rust=$engine; fi
echo "$engine $routing $vendor $rust"
