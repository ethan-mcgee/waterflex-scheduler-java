#!/usr/bin/env bash
# Deploy one release to the scheduler VM: check out its git tag, bring its images, record the release in the env file and
# start the stack on it. The scheduler images are tagged by the tag's commit, the routing image by the last commit that
# changed what it is built from, and the patched third-party images by the last commit that changed them (infra/images).
# So a release that leaves routing alone reuses its image and does not reload the road graph, and one that leaves the
# third-party images alone does not restart the database or the proxy. The Rust scheduler's image is brought when a pool
# runs it (SCHEDULER_BOOKING_ENGINE=rs or SCHEDULER_DAILY_ENGINE=rs in the env file). Run it on the VM from this
# repository's checkout, which stays at the tag. Rolling back is the same command with the earlier tag; its images are
# reused while they are still on the VM. From a workstation, infra/deploy-vm.ps1 runs it for you.
#
#   bash infra/release-vm.sh v2026.11.13.1
#
# A release is an annotated tag on a commit already merged into main, made and pushed from a workstation:
#
#   git tag -a v2026.11.13.1 -m "<what changed>" <commit> && git push origin v2026.11.13.1
#
# Images are built by GitHub Actions (.github/workflows/images.yml) and pulled from SCHEDULER_IMAGE_REGISTRY (default
# ghcr.io/ethan-mcgee), then tagged with the local names Compose runs. An image already here is reused. A VM that cannot
# reach the registry gets the same images from a workstation (infra/ship-images.sh). RELEASE_BUILD_ON_VM=1 builds a
# missing image here instead, for the sandbox; the VM itself (2 vCPU) should never run the Maven build.
#
# ENV_FILE (default deploy/vm/.env) holds the stack's settings; the script changes only SCHEDULER_RELEASE,
# SCHEDULER_REVISION, ROUTING_REVISION, VENDOR_REVISION and the three pull policies (missing) in it. COMPOSE_FILE (default
# deploy/vm/docker-compose.yml) lets the sandbox rehearse a release, and RELEASE_REMOTE (default origin) is where tags and
# main are read. Every release is appended to deploy/vm/releases.log, with the registry digest of each image it pulled.
set -euo pipefail

# Everything runs from main, which bash reads whole before running: the checkout below replaces this file with the
# tag's version, and a script read line by line would go on with the new file's lines.
main() {
  fail() { echo "release: $*" >&2; exit 1; }

  local tag=${1:-}
  [[ $tag =~ ^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[0-9]+$ ]] || fail "name a release tag v<year>.<month>.<day>.<n>, for example v2026.11.13.1 (got '$tag')"
  cd "$(git rev-parse --show-toplevel)"
  local env_file=${ENV_FILE:-deploy/vm/.env}
  local remote=${RELEASE_REMOTE:-origin}
  local registry=${SCHEDULER_IMAGE_REGISTRY:-ghcr.io/ethan-mcgee}
  export COMPOSE_FILE=${COMPOSE_FILE:-deploy/vm/docker-compose.yml}
  local log=deploy/vm/releases.log
  [[ -f $env_file ]] || fail "no $env_file; copy deploy/vm/.env.example and fill it in (deploy/vm/README.md)"
  [[ $registry =~ ^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)*$ ]] || fail "SCHEDULER_IMAGE_REGISTRY is not a registry path: '$registry'"
  local compose=(docker compose --env-file "$env_file")

  # A changed or untracked file would be built into the images under the tag's name. The env file is the script's own
  # to change (the sandbox's is tracked) and is never built into an image.
  [[ -z $(git status --porcelain -- . ":(exclude)$env_file") ]] || { git status --short >&2; fail "the checkout has changes; a release builds only its tag"; }

  # The tag must be the one everyone sees on the remote, annotated, and on main. A tag that moved on the remote stops the
  # fetch ("would clobber existing tag") rather than replacing the one already here.
  git fetch --tags "$remote" main || fail "could not fetch $remote; if a tag moved there, compare git ls-remote --tags $remote with git show-ref --tags"
  local main_commit published
  main_commit=$(git rev-parse FETCH_HEAD)
  [[ $(git cat-file -t "refs/tags/$tag" 2>/dev/null) == tag ]] || fail "$tag is not an annotated tag on $remote"
  published=$(git ls-remote "$remote" "refs/tags/$tag" | cut -f1)
  [[ -n $published && $published == "$(git rev-parse "refs/tags/$tag")" ]] || fail "$tag here differs from $remote's"
  git merge-base --is-ancestor "$tag^{commit}" "$main_commit" || fail "$tag is not on $remote's main; release merged commits only"

  # The image tags come from this checkout's infra/image-revisions.sh, before the checkout, so a rollback to a tag older
  # than that script still gets them.
  local revisions revision routing vendor rust previous
  revisions=$(bash infra/image-revisions.sh "$tag") || fail "could not name $tag's images"
  read -r revision routing vendor rust <<<"$revisions"
  previous=$(sed -n 's/^SCHEDULER_RELEASE=\([^[:space:]]*\).*/\1/p' "$env_file" | tail -n 1)
  git -c advice.detachedHead=false checkout --quiet --detach "$tag"
  # The shell's values win over the env file's while Compose resolves the image names and build arguments. With the
  # policies at missing, `up` starts the images checked below instead of rebuilding them (and restarting what runs them).
  export SCHEDULER_RELEASE=$tag SCHEDULER_REVISION=$revision ROUTING_REVISION=$routing
  export SCHEDULER_PULL_POLICY=missing ROUTING_PULL_POLICY=missing
  # "none" for a tag older than infra/images: its Compose file names the upstream images and reads neither value.
  export VENDOR_REVISION=$vendor VENDOR_PULL_POLICY=missing

  # Prometheus and address lookup are profiles. One this VM runs belongs to the release, however it was started
  # (COMPOSE_PROFILES in the env file, or --profile by hand); one it does not run is neither pulled nor started.
  local service
  for service in prometheus:monitoring nominatim:nominatim; do
    if [[ -n $("${compose[@]}" --profile "${service#*:}" ps --all --quiet "${service%:*}") ]]; then compose+=(--profile "${service#*:}"); fi
  done

  local images expected name vendored=(nginx postgres prometheus nominatim)
  images=$("${compose[@]}" config --images | grep '^waterflex-scheduler-' | sort -u || true)
  expected=$(printf '%s\n' "waterflex-scheduler-engine:$revision" "waterflex-scheduler-rs:$rust" "waterflex-scheduler-routing:$routing"
    printf "waterflex-scheduler-%s:$vendor\n" "${vendored[@]}")
  grep -qx "waterflex-scheduler-engine:$revision" <<<"$images" || fail "the scheduler image is not tagged $revision; is SCHEDULER_IMAGE set in $env_file or the shell?"
  if grep -vxF "$expected" <<<"$images"; then fail "the images above are not the release's"; fi

  # Each image is brought only when it is not here yet: pulling or building one anew would restart what runs it. The
  # sandbox runs no routing-omaha, so it has no routing image to bring. Each image's source goes into the release log.
  local sources=()
  obtain() {
    local service=$1 image=$2 commit=$3 source
    grep -qx "$image" <<<"$images" || return 0
    if docker image inspect "$image" > /dev/null 2>&1; then
      echo "== Reusing $image"
    elif [[ ${RELEASE_BUILD_ON_VM:-0} == 1 ]]; then
      echo "== Building $image (RELEASE_BUILD_ON_VM=1)"
      "${compose[@]}" build "$service"
    else
      echo "== Pulling $registry/$image"
      docker pull --quiet "$registry/$image" > /dev/null \
        || fail "could not pull $registry/$image; if images.yml has not built it, run it for $tag, and if this VM cannot reach the registry, ship it from a workstation: infra/deploy-vm.ps1 -Release $tag -Ship"
      docker tag "$registry/$image" "$image"
    fi
    local built
    built=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
    [[ $built == "$commit" ]] || fail "$image was built from '$built', not $commit; remove it (docker image rm $image) and run again"
    # A pulled image keeps the registry's digest. One shipped from a workstation (docker save and load drop the digest)
    # or built here is recorded by its image ID, which docker save and load keep.
    source=$(docker image inspect --format '{{range .RepoDigests}}{{.}} {{end}}' "$image" | tr ' ' '\n' | grep -m1 . \
      || docker image inspect --format 'id={{.Id}}' "$image")
    sources+=("${service}=${source}")
  }
  obtain scheduler-admin "waterflex-scheduler-engine:$revision" "$revision"
  # Either pool may run it, and only one that does can build it.
  local rust_pool=scheduler-daily
  if "${compose[@]}" config --images scheduler-booking | grep '^waterflex-scheduler-rs:' > /dev/null; then rust_pool=scheduler-booking; fi
  obtain "$rust_pool" "waterflex-scheduler-rs:$rust" "$rust"
  obtain routing-omaha "waterflex-scheduler-routing:$routing" "$routing"
  declare -A runs=([nginx]=scheduler-proxy [postgres]=scheduler-db [prometheus]=prometheus [nominatim]=nominatim)
  for name in "${vendored[@]}"; do obtain "${runs[$name]}" "waterflex-scheduler-$name:$vendor" "$vendor"; done

  # Recorded before the start, so a later `docker compose up` brings back this release even if this start fails.
  set_key() {
    if grep -q "^$1=" "$env_file"; then sed -i "s|^$1=.*|$1=$2|" "$env_file"; else printf '%s=%s\n' "$1" "$2" >> "$env_file"; fi
  }
  set_key SCHEDULER_RELEASE "$tag"
  set_key SCHEDULER_REVISION "$revision"
  set_key ROUTING_REVISION "$routing"
  set_key VENDOR_REVISION "$vendor"
  set_key SCHEDULER_PULL_POLICY missing
  set_key ROUTING_PULL_POLICY missing
  set_key VENDOR_PULL_POLICY missing

  echo "== Starting $tag (migrations first; a new road graph takes minutes to load)"
  if ! "${compose[@]}" up -d --wait --wait-timeout 900; then
    "${compose[@]}" ps >&2
    fail "$tag did not become healthy; roll back with: bash infra/release-vm.sh ${previous:-<previous tag>}"
  fi
  local running
  running=$("${compose[@]}" ps --format '{{.Image}}' | grep '^waterflex-scheduler-' | sort -u || true)
  if grep -vxF "$expected" <<<"$running"; then fail "the containers above do not run $tag"; fi

  printf '%s %s %s routing=%s vendor=%s previous=%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$tag" "$revision" "$routing" "$vendor" "${previous:-none}" "${sources[*]}" >> "$log"
  echo "== $tag ($revision, routing $routing, third-party $vendor) is running; recorded in $log"
}

main "$@"
