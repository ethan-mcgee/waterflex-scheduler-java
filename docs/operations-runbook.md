# Scheduler operations runbook

The scheduler runs on its own VM and is reached only through `/api/v1`. On that VM it runs beside one routing service per served metro, its Postgres database (thin store, tenants, route cache), and Nominatim when address lookup is on. Every calculation runs inside the scheduler's own replicas. This runbook covers running that set. The API contract is `docs/api/openapi-v1.yaml`, the host's side is `docs/integration-guide.md`, and the design is `docs/stateless-api-design.md`.

## TLS

`scheduler-proxy` terminates TLS for the API. WaterFlex Software calls `https://<name>/api/v1` on `SCHEDULER_API_BIND`, port 443 by default (`SCHEDULER_API_PORT`), with TLS 1.2 or 1.3. The certificate and key are `fullchain.pem` and `privkey.pem` in `SCHEDULER_TLS_DIR` (`deploy/vm/tls` by default), mounted read-only; the proxy does not start without them. This listener serves only `/api/v1/*` and `/health/live`. Any other path answers 404, and plain HTTP sent to it answers 400, both as a `Problem`.

The proxy's second listener is plain HTTP on `SCHEDULER_MANAGEMENT_BIND` (loopback by default), port `SCHEDULER_PRIVATE_PORT` (8000), for operators and studies on the VM. It serves the same API plus the detailed `/health` (a booking replica) and `/health/daily` (a daily replica). Never publish it where WaterFlex Software or anyone else can reach it: bearer tokens would cross it unencrypted.

Connections inside the VM stay plain HTTP on its Docker network, which never leaves the machine:

- **The scheduler to each routing service:** with a bearer token (`ROUTING_AUTH_TOKEN`). Encrypt it if a routing service ever runs on another machine.
- **The scheduler to Nominatim:** when `GEOCODING_MODE=NOMINATIM`, on the same terms.

### Rotate the certificate

1. Put the new `fullchain.pem` (the certificate followed by its intermediates) and `privkey.pem` in `SCHEDULER_TLS_DIR`, replacing the old ones.
2. Check that nginx can read them, then reload it. A reload finishes the calls in progress on the old certificate:

   ```sh
   docker compose -f deploy/vm/docker-compose.yml --env-file deploy/vm/.env exec scheduler-proxy nginx -t
   docker compose -f deploy/vm/docker-compose.yml --env-file deploy/vm/.env exec scheduler-proxy nginx -s reload
   ```

3. Check what the API now serves:

   ```sh
   openssl s_client -connect <SCHEDULER_API_BIND>:443 -servername <name> </dev/null 2>/dev/null | openssl x509 -noout -subject -enddate
   ```

Renew well before `notAfter`: an expired certificate stops every host call. If `nginx -t` fails, the running proxy keeps the old files; fix them before reloading.

## Settings

Each setting, whether it is required, and what it controls:

- **`SCHEDULER_RETENTION_DAYS`**
  - **Required:** Yes, no default.
  - **Meaning:** Days the thin store keeps requests, proposals, offers and receipts (1 to 3650). The scheduler refuses to start without it.
- **`JDBC_DATABASE_URL`, `DATABASE_USER`, `DATABASE_PASSWORD`**
  - **Required:** Yes.
  - **Meaning:** The scheduler's database login. It must be a member of `scheduler_app`, never the schema owner. The operator commands use the same variables with the owner's login.
- **`ROUTING_METRO_URLS`**
  - **Required:** Yes.
  - **Meaning:** One `metro=url` entry per served metro. A busy metro may list several replicas of its routing service separated by `|` (`omaha=http://routing-omaha-1:8001|http://routing-omaha-2:8001`); see "Scaling, in order".
- **`ROUTING_AUTH_TOKEN`**
  - **Required:** Yes.
  - **Meaning:** Shared bearer token of the routing services, at least 32 characters.
- **`GEOCODING_MODE`, `NOMINATIM_URL`**
  - **Required:** No.
  - **Meaning:** `COORDINATES_REQUIRED` (default) or `NOMINATIM`.
- **`SCHEDULER_ROLE`**
  - **Required:** No.
  - **Meaning:** `booking`, `daily` or `all` (default). Every replica answers every route; a `booking` replica takes no queued daily work. Any other value stops the replica at startup. See "Replica roles".
- **`SCHEDULER_BOOKING_ENGINE`, `SCHEDULER_DAILY_ENGINE`**
  - **Required:** No.
  - **Meaning:** What the booking pool and the daily pool run: empty (default) for the Java scheduler, `rs` for the Rust one. See "The Rust scheduler".
- **`SCHEDULER_SEARCH_CAPACITY`**
  - **Required:** No.
  - **Meaning:** Concurrent searches per replica of the Java scheduler. 0 means 2, or 1 on a one-processor machine.
- **`SCHEDULER_BOOKING_CONCURRENT_LIMIT`**
  - **Required:** No.
  - **Meaning:** Booking searches a replica of the Rust scheduler works on at once, 1 to 64, default 8. One client can have three in four of them; its further searches wait.
- **`SCHEDULER_DB_POOL_SIZE`**
  - **Required:** No.
  - **Meaning:** Database connections per replica, default 10. It must exceed the search capacity plus the confirm slots, with headroom for refinements and route fetches (a search holds a connection while its routes and refinement take more); the replica refuses to start otherwise. Capacity plus 6 is a safe size.
- **`SCHEDULER_BOOKING_PUBLISH_RESERVE_MS`**
  - **Required:** No.
  - **Meaning:** The part of a client's `bookingDeadlineMs` a booking search keeps back from exploration to validate, prepare and publish its offers, 800 to 1000, default 1000. The Rust scheduler takes 100 to 4000. The request log's `commitMs` says how much of it each search used.
- **`SCHEDULER_BOOKING_REFINEMENT_MS`**
  - **Required:** No.
  - **Meaning:** The operator's cap on an optional booking refinement, 0 to 3000, default 2000 (250 before 2026-10-20); a client's `policy.bookingRefinementMs` replaces it.
- **`SCHEDULER_SEARCH_CONFIRM_SLOTS`**
  - **Required:** No.
  - **Meaning:** Slots beyond the search capacity that only confirms may take, 0 to the capacity, default 1: a confirm (a few milliseconds of work) then never waits for a running search to finish. Confirms also start before any waiting search.
- **`SCHEDULER_SEARCH_BACKGROUND_LIMIT`**
  - **Required:** No.
  - **Meaning:** Daily and repair calculations this replica runs at once, 1 (default) to the search capacity. Raise it only on daily replicas.
- **`SCHEDULER_INSERTIONS_CONCURRENT_LIMIT`**
  - **Required:** No.
  - **Meaning:** Route insertion calls (`POST /api/v1/routes/insertions`) this replica answers at once, 1 to 64, default 4. They take no search slot, so this is their only limit; a call past it answers 429 `BUSY` with `Retry-After: 1` at once.
- **`SCHEDULER_DAILY_QUEUE_WORKERS`**
  - **Required:** No.
  - **Meaning:** Workers taking queued daily and repair proposals on this replica, default 1; set it to the background limit. 0 leaves the queue to other replicas, as does `SCHEDULER_ROLE=booking`.
- **`SCHEDULER_SHUTDOWN_GRACE`**
  - **Required:** No.
  - **Meaning:** How long each shutdown phase may take, default `30s`: the daily queue's drain, then the web server's drain of calls in progress. A container's stop grace must exceed twice it (the compose files set 75 s).
- **`SCHEDULER_DAILY_QUEUE_DRAIN_MS`**
  - **Required:** No.
  - **Meaning:** How long a stopping replica lets its running queued jobs finish, default 25000 (0 to 600000), within the grace above. A job still running then is stopped and queued again at once for another replica, with its attempt not counted.
- **`SCHEDULER_CANCEL_POLL_MS`**
  - **Required:** No.
  - **Meaning:** How often a replica reads the cancellations other replicas recorded for the calls it runs, default 500.
- **`ROUTING_IDENTITY_TTL_MS`**
  - **Required:** No.
  - **Meaning:** How long a routing identity fetched from a routing service's `/health` is trusted, default 2000; the service still refuses a call with a changed identity (409), which drops the remembered one.
- **`ROUTING_FLIGHTS_THREADS`, `ROUTING_FLIGHTS_QUEUE`**
  - **Required:** No.
  - **Meaning:** Leg batches a replica fetches from a routing service at once (8) and lets wait (64).
- **`ROUTING_CH_ENABLED`, `ROUTING_PARALLELISM` (routing service)**
  - **Required:** No.
  - **Meaning:** Serve the map version's contraction hierarchy graph (default true; false serves the flexible graph, with another routing identity) and route a request's pairs on this many threads (0, the default, means the processors available).
- **`SCHEDULER_DAILY_QUEUE_POLL_MS`, `SCHEDULER_DAILY_QUEUE_MAX_WAIT_MINUTES`, `SCHEDULER_DAILY_QUEUE_TENANT_LIMIT`**
  - **Required:** No.
  - **Meaning:** How often an idle worker looks for work queued on another replica (500 ms); how long a queued request may wait before it completes with 429 without running (15 minutes); how many requests one client may have queued or running (50).
- **`MANAGEMENT_PORT`**
  - **Required:** No.
  - **Meaning:** Port of `/actuator/health` and `/actuator/prometheus`, default 9000. Keep it private.
- **`LOGGING_STRUCTURED_FORMAT_CONSOLE`**
  - **Required:** No.
  - **Meaning:** `ecs` for JSON log lines.
- **`TIMEFOLD_LOG_LEVEL`**
  - **Required:** No.
  - **Meaning:** Log level of the Timefold solver's own lines, default `WARN`. Its per-solve INFO lines repeat the daily receipt line, which carries the tenant and `requestId`; set `INFO` or `DEBUG` to diagnose one solve.
- **`SCHEDULER_STUDY_RECEIPTS`**
  - **Required:** No.
  - **Meaning:** Studies only, default `false`; leave it off in production. On a daily replica, every daily or repair calculation also logs one `Study receipt {json}` line: variant and seed, each phase's budget, time and termination, the decision and reason, and the reference and proposed plans' cost, overtime and five fairness measures as the workstation harness reads them (variance, highest utilization, utilization spread and absolute deviation in DECIMAL128, and Timefold's load balance, all as plain strings), with the cost ceiling. A plan the policy cannot measure is named (`INVALID_PLAN`, `UNASSIGNED_VISITS`), never zero-filled. It costs a validation of each plan after the search. Moves per second come from Timefold's own phase lines at `TIMEFOLD_LOG_LEVEL=INFO`.
- **`SCHEDULER_STUDY_PROFILES`**
  - **Required:** No.
  - **Meaning:** Studies only, default empty; leave it empty in production. A directory inside a daily replica (mount it from the host) where every phase of every daily or repair calculation is recorded with Java Flight Recorder on the JDK's `profile` configuration, as `<proposalId>-<phase>.jfr`, the same recording the workstation harness makes around each solve. The study receipt names each phase's file and the thread the phases ran on. The JDK's sampling costs about one percent of the search.
- **`SCHEDULER_RELEASE`, `SCHEDULER_REVISION`, `ROUTING_REVISION`, `VENDOR_REVISION`**
  - **Required:** No; on the VM `infra/release-vm.sh` writes them ("Releases").
  - **Meaning:** The release the VM runs: its git tag, its commit, the last commit that changed what the routing image is built from, and the last commit that changed the patched third-party images (`infra/images`). The images are tagged by the commits (`waterflex-scheduler-engine` and `-rs:<SCHEDULER_REVISION>`, `waterflex-scheduler-routing:<ROUTING_REVISION>`, and `waterflex-scheduler-nginx`, `-postgres`, `-prometheus` and `-nominatim:<VENDOR_REVISION>`), and a build stamps its commit into the image. Unset, the images are tagged `dev`.
- **`SCHEDULER_PULL_POLICY`, `ROUTING_PULL_POLICY`, `VENDOR_PULL_POLICY`**
  - **Required:** No.
  - **Meaning:** Whether `docker compose up` rebuilds the images from the checkout, default `build` (the sandbox, the rehearsal and CI). The VM's `.env` sets `missing`, so `up` runs the release's images and never rebuilds them under the release's name.
- **`SCHEDULER_IMAGE`**
  - **Required:** No.
  - **Meaning:** Pins the scheduler image every pool and the admin task run, in place of the release's and whatever `SCHEDULER_BOOKING_ENGINE` and `SCHEDULER_DAILY_ENGINE` say. A study pins a tag built from one commit, with `SCHEDULER_PULL_POLICY=never`, so the stack cannot rebuild the working tree under it.

## Install

`deploy/vm/README.md` installs the VM from `deploy/vm/docker-compose.yml`. The rest of this runbook applies to that stack and to any other way of running the same services.

## Database and login

The scheduler owns its database. Its schema comes only from the migrations in the jar, applied by the owner:

```sh
JDBC_DATABASE_URL=<url> DATABASE_USER=<owner> DATABASE_PASSWORD=<owner password> \
SCHEDULER_DB_LOGIN=scheduler SCHEDULER_DB_PASSWORD=<16 to 128 of A-Z a-z 0-9 . _ ~ -> \
java -jar scheduler-service.jar --command=migrate
```

On the VM, the `scheduler-admin` service runs this on every start. The serving scheduler never migrates. It checks the schema with its own login, and the readiness component `schema` stays down until the database matches the build.

The running scheduler logs in as a member of `scheduler_app`, which holds exactly what it needs:

- it can read `tenant` and `tenant_api_token`
- it can read and write `road_route_cache`
- it can act as `scheduler_tenant`, whose row-level policies confine each transaction to one tenant's thin store rows
- it can run the purge function `scheduler_purge`

`scheduler_app` does not inherit `scheduler_tenant`'s table grants, so the login reads thin store rows only inside a transaction that has switched to that role and set the tenant. It cannot change the schema, write tenants or change tokens.

`--command=migrate` creates the login after the migrations, or sets its password when it exists. It refuses the migrating user and any role with superuser, bypass-RLS, create-role or create-database rights. Rotating the password is: run it with the new password, then restart the scheduler with it.

## Start, stop and upgrade

Start order: database, `--command=migrate` (migrations and the login), routing services, Nominatim (if used), then the scheduler. The scheduler starts without its dependencies, but `/health` answers 503 until they answer.

Stop the scheduler first. A stopping replica stops taking queued jobs, lets running ones finish for `SCHEDULER_DAILY_QUEUE_DRAIN_MS`, and queues any still running again at once for another replica. The web server then drains the calls in progress (booking searches end within their deadline) for up to `SCHEDULER_SHUTDOWN_GRACE`. A call cut off by a forced kill is lost and the host retries it with the same `requestId`; an unfinished claim is taken over when its lease expires, and a running job that was not handed back is taken again by another replica's worker once its lease passes, at most three times.

Upgrade:

1. Run `--command=migrate` with the new jar. On the VM, `infra/release-vm.sh` ("Releases", below) does this through `scheduler-admin` before the scheduler starts.
2. Replace the scheduler replicas.
3. Wait for `/health` to answer 200 with the new `revision`.

Rollback is the reverse: start the previous scheduler. On the VM that is `infra/deploy-vm.ps1 -Release` with the previous tag, which reuses its images while they are still on the VM and pulls them from GHCR otherwise. Migrations are forward only. A migration that removes something the previous version reads is called out in the design doc's "Contract changes" table and its pull request.

Rolling back past #152 (late snapshots keep holds) needs one more step. From #152 on, the stored booking day state carries `superseded` and `unwritten`, which an earlier build refuses to read, so its booking calls would answer 500 for every day written since. Stop the scheduler, delete the booking day rows (`DELETE FROM api_booking_day;` as the owner role; holds live 10 minutes, so this releases at most the holds of the last 10 minutes, and confirmed bookings live in the host's records), then start the previous build.

### Releases

A release is an annotated git tag `v<year>.<month>.<day>.<n>` on a commit merged into `main`, made and pushed from a workstation:

```sh
git fetch origin
git tag -a v2026.11.13.1 -m "<what changed>" origin/main
git push origin v2026.11.13.1
```

The images already exist by then. After CI passes on a push to `main`, [the images workflow](../.github/workflows/images.yml) builds the VM's images and pushes them to GHCR as `ghcr.io/ethan-mcgee/waterflex-scheduler-<name>:<commit>`: `engine` and `rs`, the Java and the Rust scheduler, tagged by the commit; `routing`, tagged by the last commit that changed what routing is built from; and `nginx`, `postgres`, `prometheus` and `nominatim`, tagged by the last commit that changed `infra/images`. An image already there is not built again. `infra/image-revisions.sh` names the tags, and every script that looks for an image uses it. Each package is set public once, in its settings after its first push, so the VM pulls it without a token.

Deploy from the workstation, which reaches the VM over SSH with a key (GitHub's runners cannot reach it):

```powershell
infra/deploy-vm.ps1 -Release v2026.11.13.1
```

The command runs these steps:

1. It checks the tag as the VM will: annotated, the same as GitHub's, and on `main`.
2. It confirms every image is in GHCR. If one is missing (a commit CI skipped because only Markdown changed, say), it runs the images workflow for the commit and waits for it.
3. It refuses a rollback to a release that lacks or changes migrations the live one applied, unless `-AllowMigration` is given after the steps in "Start, stop and upgrade".
4. On the VM it checks out the tag, so the tag's own `infra/release-vm.sh` runs, and runs it.
5. It runs the read-only live check (`infra/check-vm-live.sh`) and confirms `/health` serves the release's commit.

Each run's commands and output are logged in `.scratch/deploy-vm/`. Rolling back is the same command with the earlier tag. `-DryRun` checks the tag and the images and prints the VM's steps without running them.

`infra/release-vm.sh` is what runs on the VM, and can be run there by hand from the checkout (`bash infra/release-vm.sh v2026.11.13.1`). It refuses a checkout with changes, a tag that is not annotated, differs from GitHub's or is not on `main`, and an image whose label names another commit. It checks out the tag (the checkout stays there) and brings each image that is not on the VM yet. It pulls the image from `SCHEDULER_IMAGE_REGISTRY` (default `ghcr.io/ethan-mcgee`) and tags it with the local name Compose runs. Prometheus and Nominatim belong to the release only on a VM that runs their profile, and the Rust scheduler only on one with a pool that runs it. It then records the release and the commits in `.env` with the pull policies at `missing`, and starts the stack with `up -d --wait`, migrations first. An image already on the VM is reused, so a release that leaves routing alone does not restart it or reload the road graph, one that leaves `infra/images` alone does not restart the database or the proxy, and a rollback starts at once. A later `docker compose up` (after changing `.env`, say) stays on the recorded release. The VM never builds an image unless `RELEASE_BUILD_ON_VM=1` asks it to, which is meant for the sandbox; its two vCPU are not for the Maven build.

A VM that cannot reach `ghcr.io` gets the same images through the workstation: `infra/deploy-vm.ps1 -Release <tag> -Ship` pulls them here and loads them into the VM over SSH (`infra/ship-images.sh`), and `release-vm.sh` then reuses them. Maps go the same way with `infra/ship-map.sh <version> <user@vm>` from Git Bash.

Each release can be read back four ways:

- **The VM's record:** `deploy/vm/releases.log` gets one line per release: its UTC time, tag, commits, the release it replaced, and where each image came from (its registry digest, or its image ID when it was shipped or built on the VM).
- **A replica:** `/health` answers its `release` and `revision`, and its start logs `Scheduler release <tag> at commit <commit>`. The release comes from `.env`, because an image is built before any tag names it; the revision is the image's own.
- **An image:** `docker image inspect` shows the label `org.opencontainers.image.revision` (the commit). `org.opencontainers.image.version` reads `unreleased` on an image from GHCR, for the same reason.
- **The VM's settings:** `SCHEDULER_RELEASE`, `SCHEDULER_REVISION`, `ROUTING_REVISION` and `VENDOR_REVISION` in `.env`.

### Testing a commit on the VM

Studies and tests run on the VM itself, on the production stack, in a window agreed with WaterFlex, and the stack goes back to its release afterwards:

```powershell
infra/deploy-vm.ps1 -Test <commit>
infra/deploy-vm.ps1 -Restore
```

`-Test` takes any pushed commit:

1. It confirms every image is in GHCR, running the images workflow for the commit when they are not.
2. It refuses a commit whose migrations differ from the live release's. `scheduler-admin` would apply them to the production database. With `-AllowMigration` it backs the database up first (`infra/backup-vm.sh`), and the restore puts that dump back before the release starts again, because the release's scheduler refuses a schema with migrations it does not know.
3. It arms the dead-man timer, so the VM restores its release by itself after `-DeadmanHours` (default 4) if `-Restore` never comes.
4. It starts the stack on the commit's images through the VM performance test's stage script (`infra/vm-perf/vm-stage.sh` with `SCHEDULER_REVISION`, `ROUTING_REVISION` and `VENDOR_REVISION`), leaving `.env` untouched, and checks that `/health` serves the commit.

With `-RustDaily` or `-RustBooking` the commit's Rust scheduler runs in that pool, whatever the live release runs there. `/health` names the release `unreleased` while a test runs. `-Restore` runs `infra/vm-perf/vm-restore.sh` and the live check. A study script pins its stages the same way ([the VM performance test](../infra/vm-perf/README.md)).

A host's bug report carries the time, the `requestId` and `X-Scheduler-Version`; `releases.log` turns the time into the build that answered.

## Containers and images

The scheduler and routing images run as uid 10001, and Compose drops every Linux capability from them and sets `no-new-privileges` (the `x-hardened` block in `deploy/vm/docker-compose.yml`); Prometheus runs the same way as `nobody`. The proxy's nginx master starts as root to run its workers as `nginx`, and keeps only `CHOWN`, `DAC_OVERRIDE`, `SETGID` and `SETUID`. Postgres and Nominatim keep their images' defaults, because their entrypoints switch users as root; neither is published.

Every upstream image is pinned by digest beside its tag (`nginx:1.31.11-alpine@sha256:...`) in a Dockerfile, so a rebuild or a new VM starts from exactly the image that was tested. The Compose files name only images built here: the scheduler, routing, portal and map-import images, and the third-party ones, which `infra/images/<name>/Dockerfile` patches on top of the pinned upstream image (`node`, the sandbox's fixture router, is one of them). `infra/test_container_hardening.py` checks both, and that one tag carries one digest in every file. Dependabot proposes new versions and digests weekly.

Each Dockerfile installs its distribution's fixes after `ARG PATCHED=<date>`, the day it last took them. Prometheus, go-pmtiles and the `gosu` that Postgres's entrypoint uses are Go programs, which carry their libraries inside, so they are compiled again from their release with a patched Go and patched modules. When Dependabot moves the tag of Prometheus or go-pmtiles, move `VERSION`, `COMMIT` and any checksum in its Dockerfile to the same release, or return to the upstream image when the scan finds nothing to fix in it. The Postgres build stops if a new base image carries another `gosu` release; move `GOSU` and `GOSU_COMMIT` then. The portal's image has no npm of its own, because npm's bundled packages carry vulnerabilities: `web/docker/npm` and `web/docker/npx` run the project's scripts and installed tools, and cannot install packages.

CI's **VM stack over HTTPS** jobs start the sandbox stack from the pull request and check it through the proxy (`infra/check-vm-stack.sh`: users and capabilities, Prometheus's configuration and scraping, TLS versions and HTTP/2, the JSON refusals, the conformance kit, a hung replica and the 503 with no replica). They pull the third-party images already published for `infra/images` and build them when the pull request changes that folder, so an image bump is exercised before it merges. The same script runs from Git Bash or Linux with `bash infra/check-vm-stack.sh`. A Prometheus major version needs one more look: its data volume may not open in the older version once it has run for a while. To move a pin by hand, read the digest, replace it in every file that names the image, then let CI run or run the script:

```sh
docker buildx imagetools inspect nginx:1.31.11-alpine --format '{{.Manifest.Digest}}'
```

### The weekly image scan

The [Maintenance workflow](../.github/workflows/maintenance.yml) runs every Monday, and on request with `gh workflow run maintenance.yml`. It scans with Grype in two jobs:

- **Build and scan:** builds every image from its Dockerfile and scans the result. A finding here means the pins need moving.
- **Scan the released image:** scans the newest release's images from GHCR, as the VM runs them. A finding here alone means that the image has fallen behind its distribution's fixes.

A finding of any severity fails the run once it has a fix. Findings without one are listed in the run's summary and do not fail it. Each full report is kept for 30 days as an artifact. When the run fails:

1. Read the run's summary, which names the package, the installed version and the version that fixes it.
2. For an operating system package, set `ARG PATCHED` to today's date in that image's Dockerfile. The rebuild takes the day's fixes, and the commit gives the image a new tag.
3. For a Go module or a Java library, raise the version in the Dockerfile that builds or replaces it. For one of the scheduler's or routing's own libraries, raise it in the Maven build. For a crate of the Rust scheduler, which carries the list of its crates for this scan, run `cargo update -p <crate>` in `scheduler-rs/`.
4. For a finding that is wrong or cannot matter, add an entry with its reason to [.grype.yaml](../.grype.yaml), for the one package version it concerns.
5. Merge, release and run the workflow again. The released job stays red until a release carries the fix.

## Health

`GET /health` on a replica's API port answers 200 `ok` when every component answers within one second, and 503 `degraded` otherwise. The body names the replica's `role`, the `release` and `revision` it was built from ("Releases"), and each component with `up` or `down` and a short detail; it never contains URLs or credentials.

- **`database`**
  - **Checked:** `SELECT 1`.
  - **Down means:** No calculation can claim its request; calls answer 503.
- **`schema`**
  - **Checked:** The database's migration history matches this build.
  - **Down means:** The database was not migrated to this version; run `--command=migrate`.
- **`routing:<metro>`**
  - **Checked:** The routing service's `/health`; the detail is its routing identity, and with several replicas how many are in rotation (`<identity> (2 of 3 replicas)`).
  - **Down means:** Calls for that metro fail. Other metros are unaffected. With several replicas it is down only when none answers.
- **`geocoding`**
  - **Checked:** Nominatim's `/status`, only in `NOMINATIM` mode.
  - **Down means:** Address-only locations are reported as skipped.

Through the proxy, `/health` and `/health/daily` on its private listener reach a booking and a daily replica. `GET /health/live` reads nothing and always answers 200; it is the only health path on the proxy's public HTTPS listener. Use it for restarts, and `/health` for taking a replica out of a load balancer. Restarting on `/health` would restart the scheduler when routing is down, which fixes nothing.

## Logs

Each `/api/v1` call writes one line to the logger `dev.waterflex.scheduler.api.requests`:

```text
INFO [tenant=acme request=2b7892ab-02be-43d3-a8e9-5086354eb54a] ... api operation="POST /api/v1/booking/offers" status=201 elapsedMs=374 queueMs=12 routingMs=212 calculationMs=97 dbMs=18 dbCalls=9 routingPairs=310 cacheHits=280 fetched=30 cpuMs=141
```

A call that ran under a deadline (booking offers and confirms, route evaluation, geometry and insertions, and a synchronous daily proposal's routing and search) also says how its time was spent: `queueMs` waiting for a search slot, `routingMs` waiting on routing (identity checks, leg fetches and the route cache reads around them), `calculationMs` in the calculation engine (for a route evaluation, timing the routes), `dbMs` and `dbCalls` in the thin store, `routingPairs` the legs the call needed with `cacheHits` served from memory or the route cache and `fetched` from the routing service, and `cpuMs` the CPU time of the threads that ran the work. Route evaluation, geometry and the daily search run on a worker thread; the call's line still carries the worker's figures, added to any the request thread measured itself, and `cpuMs` is left out when one thread's CPU time is unknown. A call whose caller stopped waiting at its deadline logs `elapsedMs` only. A slow search with high `routingMs` and `fetched` is cold routing (new addresses, or a cache gone cold after a map change); one with high `calculationMs` is the engine; one with high `queueMs` waited for a slot behind other calls (add capacity or replicas).

Every line written while serving the call, including the solver's worker thread, carries the same tenant and the host's `requestId`. Search by `requestId` to follow one call. With `LOGGING_STRUCTURED_FORMAT_CONSOLE=ecs` the same fields are JSON properties.

Lines to act on:

- `Retention purge failed`: the purge did not run; it tries again the next day. Check the database.
- `Readiness check ... failed`: a dependency is down; the exception names it.
- `Refinement result for job ... failed validation`: the search published its insertion offers instead. Report it with the `requestId`.

## Metrics

`http://<replica>:9000/actuator/prometheus` on each replica. On the VM the replicas publish no ports: Prometheus (`--profile monitoring`) finds every replica of both pools by name, and `scheduler_replica_info{role}` (always 1) labels each one's role, so every meter below can be split by pool.

- **`http_server_requests_seconds` by `uri` and `status`:** Latency per operation; booking offers should stay within the client's `bookingDeadlineMs` plus network time.
- **`scheduler_admission_rejections_total`:** Rising: replicas are saturated and hosts see 429 (including daily proposals refused because the calculations ahead would not finish in time, and requests whose deadline passed in the queue). Add capacity.
- **`scheduler_admission_active`, `scheduler_admission_queued`:** Sustained queue: searches wait for a slot.
- **`scheduler_routing_leg_requests_total`, `scheduler_routing_pairs_total` by `metro`:** Routing load per metro; a jump after a map change is the cold cache filling.
- **`scheduler_booking_refinement_invalid_total`:** Should stay 0.
- **`scheduler_booking_refinement_shed_total`:** Optional refinements skipped because booking requests were queued. A steady rise means booking desks often wait for a slot: add booking capacity.
- **`scheduler_requests_cancelled_total`:** Host cancellations.
- **`scheduler_admission_evictions_total`:** Queued searches that gave their place in a full queue to a search of a client with fewer waiting, or to an arriving confirm (confirms start before waiting searches and are never evicted). Rising: one client's desks fill the booking queue; add booking capacity.
- **`scheduler_daily_queue_started_total`, `scheduler_daily_queue_expired_total`, `scheduler_daily_queue_failed_total`:** Queued proposals this replica started; ones that waited longer than `MAX_WAIT_MINUTES` (hosts got 429: add daily capacity); ones that failed unexpectedly and were queued again (read the logs). The queue's depth is `SELECT state, count(*) FROM api_daily_job WHERE state <> 'DONE' GROUP BY state` as the owner role.
- **`scheduler_retention_deleted_total`:** Grows once a day after the first period has passed.
- **`scheduler_request_phase_seconds` by `operation` and `phase` (`queue`, `routing`, `calculation`, `db`, `commit`):** The request log's phase times as histograms: graph p95 per phase to see whether a slow booking search waited for a slot, for routing, for the engine or for the database.
- **`scheduler_replica_info{role}`, `scheduler_admission_background_limit`:** The replica's role and how many daily calculations it runs at once.

## Retention

A purge runs daily at 03:45 America/Chicago. It deletes rows older than `SCHEDULER_RETENTION_DAYS` in batches of 5,000 per table until none remain. A row still referenced by a newer row stays until both have aged. Every replica may run it; rows another replica has locked are skipped. To run it by hand as the scheduler's login:

```sql
SELECT scheduler_purge(now() - make_interval(days => <days>), 5000);  -- repeat until it returns 0
```

The function refuses a cutoff less than one day old. A request purged this way is forgotten: a host repeating its `requestId` gets a new calculation.

## Tokens

Each client (tenant) has its own bearer tokens, issued by the scheduler's command line as the database owner. On the VM:

```sh
docker compose -f deploy/vm/docker-compose.yml --env-file deploy/vm/.env run --rm scheduler-admin --command=issue-token <tenantId> "<tenant name>" "<token label>"
#   --command=revoke-token <tokenId> | list-tokens <tenantId> | list-tenants | disable-tenant <tenantId> | enable-tenant <tenantId>
```

The token is printed once and stored only as a digest; hand it over through a secret channel and never write it to a file on the VM. `list-tokens` shows a tenant's token IDs, labels and dates, never a token. A disabled tenant's tokens answer 401 until it is enabled again. A revoked token answers 401 at once, and revocation cannot be undone.

### Rotate a tenant's token

A tenant may hold several active tokens, so a rotation never interrupts the host:

1. Issue a new token for the tenant with a label that dates it, for example `primary-2027-05`, and give it to WaterFlex Software's operators through their secret store.
2. They deploy it and confirm that `GET /api/v1/whoami` answers 200 with the new token. The scheduler does not record which token a call used, so their confirmation is the signal.
3. Find the old token's ID with `--command=list-tokens <tenantId>` (by its label and creation date) and revoke it with `--command=revoke-token <tokenId>`.
4. Run `list-tokens` again: the old token shows `revoked`, the new one `active`.

Rotate on a schedule agreed with WaterFlex Software, and at once when a token may have been exposed: then revoke first (`revoke-token`, or `disable-tenant` to stop every token of the tenant) and issue the replacement after.

### Study tokens

The study and backtest scripts in `infra/` never write a token to a file. Those that manage the rehearsal or local stack (`run-stack-verification.ps1`, `run-backtest-replay.ps1`, `run-backtest-simulation.ps1`, `run-booking-configuration-study.ps1`, `run-refinement-study.ps1`) issue their own tokens into their process's environment, pass them to the kit's tools with `--token-env`, and revoke them when they end (`infra/study-token.psm1`); a token a script could not revoke is named in a warning. Those that run against a scheduler they do not manage (`run-horizon-study.ps1`, `run-threshold-study.ps1`, `run-shell-probes.ps1`) read the token from `$env:SCHEDULER_STUDY_TOKEN` (or `-TokenEnv <variable>`). Set it in the PowerShell session that starts the study, then revoke the token when the study ends:

```powershell
$env:SCHEDULER_STUDY_TOKEN = (docker compose run --rm scheduler-admin --command=issue-token loadtest "Load test" "<study>" | Select-String '^token: ').Line.Substring(7)
```

## Maps and routing identity

Each prepared map version carries two road graphs, `graph` (flexible) and `graph-ch-car-v1` (contraction hierarchy, which answers a query in a fraction of the time and CPU); `infra/prepare-map.ps1` prepares both, the manifest lists both, and activation requires both. The routing service serves the CH graph by default (`ROUTING_CH_ENABLED=true`). Switching between the two changes the routing identity exactly as a map change does: every route cache goes cold and a call in flight on the old identity is refused and retried by the host.

The routing service only reads its map version: it runs as uid 10001 with the map volume mounted read-only (`ROUTING_GRAPH_READ_ONLY=true`), so GraphHopper takes no lock. Only preparation writes a graph, on the build machine (`routing-prepare` in the development Compose file, as root). A version without its prepared graph therefore stops the routing service at start (`No prepared road graph in ...`) rather than being imported on the VM, and a graph is never prepared into a version directory a routing service is serving, since nothing protects a reader from a graph rewritten under it.

A map refresh prepares a new version beside the active one and switches to it (README, "Map versions"). Pause booking during the switch. The routing identity in `/health` changes with the map. The scheduler's route cache is keyed by identity, so it starts cold and routing load is higher until it fills.

Local development stack, as of 2026-10-20: the active map is 2026-10-13 (`waterflex-nominatim-preview-2026-10-13`). Two older volumes are left to delete once bookings on it are confirmed: `waterflex-scheduler-java_nominatim-db` (the volume the base compose file mounts without the map overlay) and `waterflex-nominatim-preview-2026-09-29-booking-coverage`. Update this line when a new version is activated.

The identity also names the GraphHopper release the routing service runs (`engineVersion` in `/health`), so upgrading GraphHopper has the same effect as a map change: deploy it like a map switch, with booking paused, and expect a cold cache. A graph prepared by an earlier release is reused when its storage versions match, which GraphHopper checks at load and logs (`version 11.1|... (9,24,7,5,2,9)`); 11.0 and 11.1 match, and on the 2026-10-13 Omaha map both returned identical legs for 400 directed pairs. A release whose storage versions differ refuses the old graph, and the map version must be prepared again with the new image.

## Backup and restore

The database holds two kinds of data. The tenants and their token digests cannot be rebuilt: losing them means issuing every client a new token. The thin store (holds, offers, proposals, receipts and the snapshots they were computed from) is not the business record, which the host owns, but losing it loses open holds and the stored answers that make a repeated `requestId` safe. Back up daily, keep the dumps at least as long as the retention period, and copy them off the VM: a dump kept only on the VM is lost with it.

`infra/backup-vm.sh` makes one dump of the `scheduler` database (`pg_dump` custom format, without the route cache's rows, which refill from routing), reads it back before keeping it, and removes dumps older than `BACKUP_KEEP_DAYS` (default `SCHEDULER_RETENTION_DAYS`). Dumps go to `BACKUP_DIR` (default `/var/backups/scheduler`) as `scheduler-<UTC time>.dump`, readable only by the user that ran it, because they hold token digests and client addresses. A failed dump leaves the earlier ones untouched. Run it from cron on the VM:

```sh
15 3 * * * cd /path/to/waterflex-scheduler-java && bash infra/backup-vm.sh >> /var/log/scheduler-backup.log 2>&1
```

To restore, on the same VM or a new one installed through step 3 of `deploy/vm/README.md`:

```sh
bash infra/restore-vm.sh /var/backups/scheduler/scheduler-<UTC time>.dump --replace
```

It stops both scheduler pools (the proxy answers 503 `SERVICE_UNAVAILABLE`, which hosts retry), recreates the `scheduler` database empty, recreates the roles `scheduler_tenant` and `scheduler_app`, restores the dump in one transaction, runs `--command=migrate` (the serving login and any migration newer than the dump) and starts the pools. A dump does not carry roles, because they belong to the Postgres server; on a new server they would be missing, and migrate would not create them because the restored history says the migration that creates them has run. A plain `pg_restore` there fails on the first grant to them. A failed restore is rolled back and leaves the database empty and the pools stopped; restore an earlier dump.

What a restore loses is everything after the dump. Tokens issued since are gone, so reissue them. Holds and offers made since are gone, and a confirm of one answers 409 `HOLD_UNAVAILABLE`, which the host treats as "search again". A `requestId` first sent after the dump runs again as a new request.

## Scaling, in order

1. `SCHEDULER_SEARCH_CAPACITY` to match the cores given to the scheduler.
2. More scheduler replicas on the same database behind a load balancer. Any replica answers any call: queued proposals (`Prefer: respond-async`) are taken by any replica's worker, and `DELETE /api/v1/requests/{requestId}` cancels a call wherever it runs (the replica that receives it records the cancel; the replica running the call stops it within about a second).
3. Replica roles: a booking pool and a daily pool of the same jar behind one address (see "Replica roles"), each scaled on its own.
4. More routing capacity for a busy metro: run more replicas of its routing service on the same map version and list them in `ROUTING_METRO_URLS` separated by `|`. The scheduler spreads routing calls over them and shares one route cache for the metro. A replica that cannot be reached, answers 5xx or reports another routing identity is left out for 5 seconds at a time while the others answer, so a map switch can be rolled one replica at a time. `routing:<metro>` stays up while any replica answers, and its detail says how many are in rotation.

## Availability

The VM layout (`deploy/vm/docker-compose.yml`) fails over only where it runs more than one of a thing. The rest is single, and the scheduler answers the host in a way that lets it retry safely while that part is restored.

- **`scheduler-proxy` (nginx)**
  - **How many:** One.
  - **When it stops:** Every call fails at the connection.
  - **What the host sees:** Connection refused or reset.
  - **Recovery:** Restart it; nothing is lost, since calls never reached a replica.
- **A scheduler replica**
  - **How many:** One or more per pool.
  - **When it stops:** The proxy stops sending it calls within 10 seconds. A synchronous call it was serving is lost; a queued day it was running is taken by another replica's worker once its lease passes (at most three attempts).
  - **What the host sees:** The call in progress fails or times out; later calls go to the other replicas.
  - **Recovery:** None needed with two or more replicas per pool. With one, start it again.
- **A hung scheduler replica** (running but not answering, such as a stuck JVM)
  - **How many:** One or more per pool.
  - **When it hangs:** Docker marks it unhealthy after about 40 seconds but neither restarts it nor drops it from its DNS, so the proxy still sends it calls. The proxy's own failure count decides instead: a booking-pool call it does not answer within 60 seconds answers the retryable 503, and the replica sits out for 30 seconds while the others answer, after which one call tries it again. A daily-pool call waits up to 300 seconds, since a synchronous proposal may route and solve for 50. Measured on the sandbox with two booking replicas, one paused: before this, about half the calls waited on the hung replica.
  - **What the host sees:** One call at a time answers 503 after the wait; the rest go to the other replicas. With one replica in the pool, which is the default layout, every call to that pool waits and answers 503 until the watchdog restarts the replica, because nothing else can answer.
  - **Recovery:** `infra/watchdog-vm.sh`, run every minute from cron (`deploy/vm/README.md`, "Watchdog"), restarts a scheduler replica that is unhealthy and whose `/health/live` also fails three times in a row, and logs each restart. Measured on the sandbox with a frozen JVM: unhealthy 40 seconds after the hang, then 32 seconds of probes and restart, then healthy 5 seconds later; with up to a minute to the next cron run, the pool is back within about 2 to 3 minutes. A replica that is unhealthy only because routing or the database is down still answers `/health/live`, and is left running, since a restart fixes neither; the watchdog logs which. It leaves a paused replica alone and does not watch routing, whose restart reloads the road graph for minutes. By hand: `docker restart <container>`.
- **Postgres (`scheduler-db`)**
  - **How many:** One.
  - **When it stops:** Nothing can be claimed, published or committed. Work in a transaction is rolled back, never half written.
  - **What the host sees:** 503 with `database` down in `/health`. The token check before a call answers 503 `SERVICE_UNAVAILABLE` with `Retry-After` (logged as `Token store unavailable`); hosts retry it.
  - **Recovery:** Restore the database. Claims resume when their leases expire.
- **Routing service**
  - **How many:** One per metro, or several listed with `|`.
  - **When it stops:** Calculating calls for that metro cannot route. Other metros are unaffected. With several replicas, the others carry the metro.
  - **What the host sees:** 503 with `routing:<metro>` down.
  - **Recovery:** Start it; loading a graph takes minutes. The in-memory route cache refills from the database cache, which is keyed by routing identity and survives.
- **Nominatim (`GEOCODING_MODE=NOMINATIM` only)**
  - **How many:** One.
  - **When it stops:** Address-only locations cannot be located. Calls that send coordinates are unaffected.
  - **What the host sees:** 503 for a call with an address-only location, and the address lookup component down in `/health`.
  - **Recovery:** Start it.

**The host's retry contract.** After a connection failure, a timeout, a 429 or a 503, send the same call again with the same `requestId` after `Retry-After` (or a short backoff without one). A finished request replays its stored answer, a claim still running elsewhere answers 429 `BUSY` (wait and repeat it), and a claim whose replica died is taken over when its lease expires, so a retry never books or commits twice. Only a 409 `STALE` needs a new snapshot and a new `requestId`.

**CPU sizing.** The compose CPU limits are ceilings, not reservations, and the defaults fill the VM's 8 vCPU exactly: booking 2 (one replica, two slots), daily 2 (one replica, two slots, which overnight optimization uses), routing 2, Postgres 1, the proxy 0.5 and Prometheus 0.5. `infra/test_vm_cpu_budget.py` fails if the defaults or `deploy/vm/.env.example` pass 8, so the pools' measured latency holds when booking, daily and routing load arrive together. Scaling one pool, by cores or by a replica, means lowering another cap first, or measuring the combined load on the VM rehearsal stack. Nominatim, when address lookup is on, has no room in that budget: once its import has finished, give it some by lowering another cap (for example `ROUTING_CPUS=1.5` with `NOMINATIM_CPUS=0.5`).

## Replica roles

`deploy/vm/docker-compose.yml` runs two pools of the scheduler behind `scheduler-proxy` (nginx, [deploy/vm/nginx.conf](../deploy/vm/nginx.conf)):

- **`scheduler-booking`**
  - **`SCHEDULER_ROLE`:** `booking`.
  - **Receives:** Everything except the routes below: booking searches, holds and confirms, commits, route evaluation, geometry and insertions, whoami, `/health`.
  - **Tuned for:** Latency. No queued daily work runs here, so bookings never wait behind a 20 second solve.
- **`scheduler-daily`**
  - **`SCHEDULER_ROLE`:** `daily`.
  - **Receives:** `POST /api/v1/daily/proposals`, `POST /api/v1/repairs/proposals`, `GET` and `DELETE /api/v1/requests/{id}`.
  - **Tuned for:** Throughput. Up to `SCHEDULER_DAILY_BACKGROUND_LIMIT` daily solves at once per replica, with as many queue workers.

Every replica, of the Java scheduler or of "The Rust scheduler", answers every route and shares the one database, so the split is about load, not correctness: if the proxy sends a call to the other pool, it still gets the right answer. Bookings keep their priority inside each Java replica as before. One replica with `SCHEDULER_ROLE=all` (the default) does both and is the right shape for a single small machine.

Scale the booking pool when booking p95 nears the client's deadline or booking replicas reject; scale the daily pool, or raise its background limit with cores to match, when queued days wait (from `queuedAt` to `startedAt`) or `scheduler_daily_queue_expired_total` rises. The proxy re-reads each pool's replicas every 10 seconds. To check which replica answered, read `role` in `/health`, or `scheduler_replica_info` in Prometheus.

## The Rust scheduler

Each pool can run the Rust scheduler ([scheduler-rs](../scheduler-rs/README.md)) in place of the Java one. Two settings in `.env` decide it, each of them `rs` for the Rust scheduler or empty for the Java one:

- **`SCHEDULER_DAILY_ENGINE`:** the daily pool, with daily and repair proposals.
- **`SCHEDULER_BOOKING_ENGINE`:** the booking pool, with bookings, commits and route calls.

Whatever the pools run, the Java scheduler applies the migrations and issues the tokens.

Both work on the same database and the same queue. Either one commits the proposals of the other, confirms the slots that the other holds, repeats the answers that the other has given and works on the days that the other has queued. A pool can therefore change over and back at any time, with a new release or without one, and whatever the other pool runs.

A host can notice the difference in a few places, which [the policy](scheduler-policy.md#planned-policy-for-the-rust-scheduler) lists. WaterFlex Software has to agree to them before the VM changes over.

### Change over

Change one pool at a time, the daily pool first, so that you know where a problem comes from:

1. Deploy a release that has the Rust scheduler's image, with both settings still empty. Nothing changes yet, but the next steps use its Compose file.
2. Check the VM's processor: `grep -c avx2 /proc/cpuinfo` prints how many processors can run the program. If it prints 0, the program ends at its start with `CPU ISA level is lower than required`, and [the image](../scheduler-rs/README.md#the-image) has to be built for an older processor.
3. Try a commit in an agreed window with `infra/deploy-vm.ps1 -Test <commit> -RustDaily` or `-RustBooking`, and put the live release back with `-Restore` ("Testing a commit on the VM").
4. Set `SCHEDULER_DAILY_ENGINE=rs` or `SCHEDULER_BOOKING_ENGINE=rs` in `deploy/vm/.env` on the VM.
5. Run `infra/deploy-vm.ps1 -Release <tag>` with the live release or the next one. It brings the image and replaces the pool's replicas. With the live release nothing else restarts.
6. Check what the pools run. The repository of the pool that has changed is `waterflex-scheduler-rs`, and `/health/daily` for the daily pool or `/health` for the booking pool answers with the same release and revision as before:

   ```sh
   docker compose -f deploy/vm/docker-compose.yml --env-file deploy/vm/.env images scheduler-daily scheduler-booking
   curl http://127.0.0.1:8000/health/daily
   curl http://127.0.0.1:8000/health
   ```

To go back, empty the setting and start the stack again, which takes seconds because the Java image is always there for the migrations:

```sh
docker compose -f deploy/vm/docker-compose.yml --env-file deploy/vm/.env up -d --wait
```

A pool of one replica answers with a retryable 503 while that is replaced. In the sandbox on a development machine this took 0.3 to 0.4 seconds on the way to the Rust scheduler and 1.7 seconds on the way back. Four offices that kept booking through both changes lost no booking, whichever scheduler had held their slots.

A release older than the Rust scheduler's image ignores the settings and runs the Java scheduler in both pools, so a rollback needs no change to them.

### What is different to operate

The measurements are from containers with two processors on an Apple M5 Pro.

In the daily pool:

- **Search time:** a search ends as soon as its plan is proven to be the best one, so many days are answered long before their search time is over.
- **Memory:** a replica needs about 10 MB at rest and needed 364 MB at most with two days of 20 technicians and 80 visits at once, so `SCHEDULER_DAILY_MEMORY=1g` is enough. The Java scheduler needs about 390 MB at rest and needed 727 MB with one such day.
- **Capacity:** `SCHEDULER_DAILY_BACKGROUND_LIMIT` is how many calculations a replica runs at once, and they share its processors. `SCHEDULER_DAILY_SEARCH_CAPACITY` has no effect.

In the booking pool:

- **Capacity:** `SCHEDULER_BOOKING_CONCURRENT_LIMIT` is how many searches a replica works on at once. They wait for roads and for the database most of the time, so there can be more of them than processors. `SCHEDULER_BOOKING_SEARCH_CAPACITY` has no effect. A confirm needs no slot.
- **Processors:** a booking takes about 5 ms of processor time, against 65 ms in the Java scheduler. Half a processor and 256 MB were enough for 16 bookings a second, so `SCHEDULER_BOOKING_CPUS` can be lowered in favor of the daily pool.
- **Memory:** a replica needs about 10 MB at rest and needed 35 MB at most while 16 offices of 20 technicians booked at once, so `SCHEDULER_BOOKING_MEMORY=512m` is enough. The Java scheduler needs about 390 MB at rest and took 1.4 GB of its 2 GB.

In both:

- **Settings without effect:** `SCHEDULER_BOOKING_JAVA_OPTIONS`, `SCHEDULER_DAILY_JAVA_OPTIONS`, `SCHEDULER_SEARCH_CONFIRM_SLOTS`, `SCHEDULER_CANCEL_POLL_MS`, `ROUTING_IDENTITY_TTL_MS`, `ROUTING_FLIGHTS_THREADS`, `ROUTING_FLIGHTS_QUEUE`, `TIMEFOLD_LOG_LEVEL`, `SCHEDULER_STUDY_RECEIPTS` and `SCHEDULER_STUDY_PROFILES`. A study reads the times of a calculation from the log and from `scheduler_request_phase_seconds`.
- **Metrics:** they have the same names. The JVM's are missing, and `process_resident_memory_bytes` says how much memory a replica uses. `scheduler_admission_evictions_total` and `scheduler_booking_refinement_invalid_total` are missing too: a waiting search keeps its place, and an arrangement that fails its check ends the call with a 500 and an error in the log.
- **Log:** the line of a call is the same but has no `cpuMs`.

## Failure modes

Symptoms you may see, their usual cause and what to do:

- **503 from calculating calls, `routing:<metro>` down**
  - **Cause:** Routing service stopped or loading its graph.
  - **Action:** Start it; loading a graph takes minutes.
- **503, `database` down**
  - **Cause:** Database unreachable.
  - **Action:** Restore the database; claims resume when their leases expire.
- **429 with `Retry-After`**
  - **Cause:** Admission full.
  - **Action:** The host retries with the same `requestId`; add capacity if it persists.
- **Symptom 401**
  - **Cause:** Token revoked, tenant disabled or wrong token.
  - **Action:** Issue a token.
- **Startup fails naming `SCHEDULER_RETENTION_DAYS`**
  - **Cause:** The period is unset or malformed.
  - **Action:** Set it.
