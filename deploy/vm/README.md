# Scheduler VM

The scheduler runs on its own VM with a fixed share of compute and is reached only through `/api/v1`. WaterFlex Software sends snapshots and gets back time windows (booking offers) or whole solved routes (daily and repair proposals, route evaluations). Nothing else connects: no portal, no shared database, no client library.

`docker-compose.yml` here is the whole VM:

- **`scheduler-db`:** The scheduler's own Postgres: tenants and token digests, the thin store, the route cache.
- **`scheduler-admin`:** One-shot, as the database owner: applies migrations and creates the serving login on every start. Operators run tenant commands through it.
- **`scheduler-proxy`:** nginx: the one API address. Its public listener terminates TLS on `SCHEDULER_API_BIND` and serves only `/api/v1` and `/health/live`; its plain listener on `SCHEDULER_MANAGEMENT_BIND` (loopback) adds `/health` and `/health/daily` for operators. It sends daily and repair proposals and `/api/v1/requests/*` to the daily pool and everything else to the booking pool ([nginx.conf](nginx.conf), [scheduler-api.conf](scheduler-api.conf)).
- **`scheduler-booking`:** Booking replicas (`SCHEDULER_ROLE=booking`): booking searches, confirms, commits and route calls. They take no queued daily work.
- **`scheduler-daily`:** Daily replicas (`SCHEDULER_ROLE=daily`): daily and repair proposals, synchronous and queued, up to `SCHEDULER_DAILY_BACKGROUND_LIMIT` at once each.
- **`routing-omaha`:** Omaha's routing service. Add one per served metro.
- **`nominatim`:** Profile `nominatim`: address lookup for locations sent without coordinates (`GEOCODING_MODE=NOMINATIM`).
- **`prometheus`:** Profile `monitoring`: scrapes every scheduler replica's metrics.

Each service has `deploy.resources` limits set from `.env`, so the VM's partition is explicit; a pool's limits apply to each of its replicas. Every replica answers every route, so a call that reaches the other pool still gets the right answer. A pool runs the Java scheduler, or the Rust one with `SCHEDULER_BOOKING_ENGINE=rs` or `SCHEDULER_DAILY_ENGINE=rs` (the runbook's ["The Rust scheduler"](../../docs/operations-runbook.md#the-rust-scheduler)). Running it is covered by [the operations runbook](../../docs/operations-runbook.md).

`sandbox.override.yml` with `sandbox.env` runs the same stack on a developer's machine, with a fixture router in place of `routing-omaha`, for WaterFlex Software developers to build against before the VM exists; see the [scheduler sandbox](../../docs/host-sandbox.md). `rehearsal.override.yml` is the owner's local rehearsal of the VM with the development stack's routing.

## TLS certificate

The proxy needs a certificate for the name WaterFlex Software calls (a DNS name on its network, or the VM's address in the certificate's subject alternative names), issued by a CA WaterFlex Software trusts. Put `fullchain.pem` (the certificate followed by its intermediates) and `privkey.pem` in `deploy/vm/tls/` (ignored by git), or set `SCHEDULER_TLS_DIR` to the directory holding them. The proxy mounts them read-only and does not start without them. The runbook's "Rotate the certificate" replaces them without a restart; [the operations runbook](../../docs/operations-runbook.md#tls) also lists how every other connection is protected.

## Install

1. Install Docker Engine with the Compose plugin, and clone this repository on the VM.
2. Copy `deploy/vm/.env.example` to `deploy/vm/.env` and fill in every empty value. Generate secrets with `openssl rand -base64 48 | tr -d '/+=' | cut -c1-48`. `SCHEDULER_RETENTION_DAYS` is your audit decision; there is no default. Put the certificate in place ("TLS certificate", above).
3. Put the maps on the VM. Prepare a version on a build machine as the main README describes (`./infra/prepare-map.ps1 -Version <version>`, which builds both road graphs, `graph` and `graph-ch-car-v1`; then validate it), and copy that version's directory into the map volume:

   ```sh
   docker volume create scheduler-vm-maps
   docker run --rm -v scheduler-vm-maps:/maps -v /path/to/prepared/versions:/src:ro alpine \
     sh -c 'mkdir -p /maps/versions && cp -a /src/<version> /maps/versions/'
   ```

   Set `ACTIVE_MAP_VERSION=<version>` in `.env`. `routing-omaha` runs as uid 10001 and mounts this volume read-only, so the copied files only need to be readable by every user, as `prepare-map.ps1` leaves them and `cp -a` keeps them. A version without both prepared graphs stops `routing-omaha` at start (`No prepared road graph in ...`).
4. Start the VM on a release, an annotated tag on `main` (the runbook's "Releases" says how to make one). From the workstation, with an SSH key for the VM:

   ```powershell
   infra/deploy-vm.ps1 -Release <tag>
   ```

   On the VM it runs `bash infra/release-vm.sh <tag>`, which checks out the tag, pulls the images GitHub Actions built for its commit from GHCR (or reuses the ones `-Ship` loaded), records the release in `.env` and starts the stack. `scheduler-admin` migrates the database and exits; both pools start after it, and `scheduler-proxy` in front of them. Loading the road graph takes minutes, and `/health` answers 503 until routing is up.
5. Check readiness from the VM on the proxy's private listener: `curl http://127.0.0.1:8000/health` answers 200 with `"role":"booking"` and `database`, `schema` and `routing:metro-omaha` up, and `curl http://127.0.0.1:8000/health/daily` the same with `"role":"daily"`. `docker compose ... ps` shows each replica healthy.
6. Issue a token for each WaterFlex Software client and hand it over through a secret channel:

   ```sh
   docker compose -f deploy/vm/docker-compose.yml --env-file deploy/vm/.env run --rm scheduler-admin \
     --command=issue-token <tenantId> "<client name>" primary
   ```

   `curl -H "Authorization: Bearer <token>" https://<name>/api/v1/whoami` answers the tenant, which also proves the certificate.
7. Prove the install end to end with the [host conformance kit](../../infra/host-conformance/README.md), from the host's network, with a token for a dedicated `conformance` tenant (never a client's). Run it again after every upgrade.
8. Schedule the daily backup and copy the dumps off the VM ("Backups", below).
9. Schedule the watchdog ("Watchdog", below).

## Upgrade

Tag the new release from a workstation, then run `infra/deploy-vm.ps1 -Release <tag>` there. It checks the tag and the images, runs `infra/release-vm.sh` on the VM and then the read-only live check (`infra/check-vm-live.sh`). `scheduler-admin` applies new migrations before the new scheduler starts, and `/health` answers the new `revision` once it serves. Rolling back is the same command with the earlier tag; the runbook's "Start, stop and upgrade" lists what a rollback past a migration needs, and the command refuses one until `-AllowMigration` says those steps are done.

To test a commit that is not released, run `infra/deploy-vm.ps1 -Test <commit>` in an agreed window and `infra/deploy-vm.ps1 -Restore` afterwards (the runbook's "Testing a commit on the VM").

## Backups

Schedule `infra/backup-vm.sh` daily from the VM's crontab, and copy `/var/backups/scheduler` (or `BACKUP_DIR`) off the VM, for example with the VM provider's backup of that directory:

```sh
15 3 * * * cd /path/to/waterflex-scheduler-java && bash infra/backup-vm.sh >> /var/log/scheduler-backup.log 2>&1
```

`bash infra/restore-vm.sh <dump> --replace` restores one, on this VM or on a new one installed through step 3. The runbook's "Backup and restore" says what a restore loses.

## Watchdog

Docker marks a hung scheduler replica unhealthy but never restarts it, and each pool has one replica by default, so a hang is an outage of that pool until the replica restarts. Run `infra/watchdog-vm.sh` every minute from the VM's crontab; it restarts a replica only when it is unhealthy and `/health/live` fails too, and prints a line only when it acts:

```sh
* * * * * cd /path/to/waterflex-scheduler-java && bash infra/watchdog-vm.sh >> /var/log/scheduler-watchdog.log 2>&1
```

The runbook's "A hung scheduler replica" says what it leaves alone and why.

## Scaling the pools

Each pool scales on its own, by replica count and by each replica's share (`.env`, then `up -d`):

- **Booking** (`SCHEDULER_BOOKING_REPLICAS`, `_CPUS`, `_MEMORY`, `_SEARCH_CAPACITY`): add replicas when booking p95 nears the client's deadline or `scheduler_admission_rejections_total` rises on booking replicas. Keep the search capacity at about the replica's cores. The Rust scheduler has no use for it and works on `SCHEDULER_BOOKING_CONCURRENT_LIMIT` searches at once.
- **Daily** (`SCHEDULER_DAILY_REPLICAS`, `_CPUS`, `_MEMORY`, `_SEARCH_CAPACITY`, `SCHEDULER_DAILY_BACKGROUND_LIMIT`): add replicas, or raise the background limit up to the search capacity with the cores to match, when queued days wait long (from `queuedAt` to `startedAt` in `GET /api/v1/requests/{id}`) or `scheduler_daily_queue_expired_total` rises. The Rust scheduler has no use for the search capacity.

A VM with fewer than 8 vCPU needs smaller caps in `.env` before it starts: Docker refuses a service whose `cpus` limit is above the machine's processors. On a 2 vCPU VM that serves only route calls (drive times for a dispatch schedule), set `SCHEDULER_BOOKING_CPUS=1` and `SCHEDULER_BOOKING_SEARCH_CAPACITY=1`; `SCHEDULER_DAILY_CPUS=0.5`, `SCHEDULER_DAILY_SEARCH_CAPACITY=1` and `SCHEDULER_DAILY_BACKGROUND_LIMIT=1`; `ROUTING_CPUS=1`, `SCHEDULER_DB_CPUS=0.5` and `SCHEDULER_PROXY_CPUS=0.25`, and leave Prometheus off. Both pools still run, so booking and daily calls are answered, but such a VM has no room for booking searches or daily solves under load; grow it toward 8 vCPU before a client uses them.

What is single on this VM, what happens when each part stops, and the host's retry contract are in the runbook's "Availability" section ([docs/operations-runbook.md](../../docs/operations-runbook.md)), with the CPU sizing caveat. The proxy finds new replicas within 10 seconds without a restart. A replica stopped while it runs a queued day leaves it to another replica once its lease passes; a synchronous call it was running fails at the caller, who repeats it with the same `requestId`.

## Another metro

A VM that serves one metro other than Omaha needs no new service: `routing-omaha` serves whatever `ACTIVE_MAP_VERSION` names, and only `ROUTING_METRO_URLS` gives it the metro ID. For Paso Robles, for example, prepare a version of the `central-coast-ca` region, copy it into the map volume, and set `ACTIVE_MAP_VERSION=<version>` and `ROUTING_METRO_URLS=metro-paso-robles=http://routing-omaha:8001`. The service name and the merged file name (`omaha.osm.pbf`) stay the same whatever the region.

To serve a second metro, copy `routing-omaha` to `routing-<metro>` with that metro's map (its own volume or version directory), and add `<metro id>=http://routing-<metro>:8001` to `ROUTING_METRO_URLS`. The metro ID is the one WaterFlex Software sends in its snapshots. For a study on the local rehearsal, a second metro needs no new service: prepare its map as a version of another region (`infra/prepare-map.ps1 -Region <region>`), leave it serving through the development stack's `routing-preview` (127.0.0.1:18001), and list it in `rehearsal.env` beside Omaha, for example `ROUTING_METRO_URLS=metro-omaha=http://host.docker.internal:8001,metro-paso-robles=http://host.docker.internal:18001`.

## Local rehearsal

The same stack runs on a development machine as its own Compose project (`scheduler-vm`), beside the development stack, with nothing shared but the development stack's routing service:

```sh
# deploy/vm/rehearsal.env (ignored by git): local secrets plus
#   SCHEDULER_API_BIND=127.0.0.1  SCHEDULER_API_PORT=18081 (HTTPS)  SCHEDULER_PRIVATE_PORT=18080 (plain)  PROMETHEUS_PORT=19091
#   ROUTING_METRO_URLS=metro-omaha=http://host.docker.internal:8001  ROUTING_AUTH_TOKEN=<the development stack's>
#   ACTIVE_MAP_VERSION=<any>  SCHEDULER_RETENTION_DAYS=30
docker compose -f deploy/vm/docker-compose.yml -f deploy/vm/rehearsal.override.yml --env-file deploy/vm/rehearsal.env --profile monitoring up -d --build
docker compose -f deploy/vm/docker-compose.yml -f deploy/vm/rehearsal.override.yml --env-file deploy/vm/rehearsal.env run --rm scheduler-admin --command=issue-token rehearsal "Rehearsal" primary
curl http://127.0.0.1:18080/health
# ... and down -v to remove it.
```

`rehearsal.override.yml` moves `routing-omaha` into an unused profile and points both pools at the development router, so the Omaha graph is not loaded twice. It also makes a self-signed certificate for `localhost` and `127.0.0.1`, so the rehearsal serves HTTPS at `https://127.0.0.1:18081` as the VM does; to trust it, copy it out with `docker compose ... cp scheduler-proxy:/etc/nginx/tls/fullchain.pem <file>`. The study scripts call the plain listener at `http://127.0.0.1:18080`. Moving to the real VM is this directory, a `.env`, the map volume and a token.

A before-and-after verification runs one image per commit: build each in its own worktree under its own tag, then bring the stack up with `SCHEDULER_IMAGE=<tag> SCHEDULER_PULL_POLICY=never` and without `--build`, so the tag is what runs. `infra/run-stack-verification.ps1` does this, with `SCHEDULER_STUDY_RECEIPTS=true` and `TIMEFOLD_LOG_LEVEL=INFO` for the study's readings, and `SCHEDULER_STUDY_PROFILES=/profiles` (a host directory mounted into the daily replica) so every phase of every proposal is flight-recorded; `infra/stack_profiles.py` attributes the recordings into the evidence. Its proposals use the client's example policy, `TABU_KOPT` with a 2 percent fairness budget (`-DailySearch`, `-FairnessBudget`).
