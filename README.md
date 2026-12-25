# WaterFlex Technician Scheduler

A booking and dispatch scheduler for field technicians, with self-hosted maps for Omaha and dealerships across metros. The scheduler is a stateless Spring Boot service with a Timefold solver behind a public API (`/api/v1`): a host such as WaterFlex Software sends a snapshot of its technicians and appointments and gets back booking offers, daily route proposals or repair proposals. The customer and dispatch portal in `web/` is one such host. In production the scheduler runs on its own VM and is reached only over HTTP.

## Architecture

The portal and other hosts call the scheduler over `/api/v1`; the scheduler owns its database and calls its own routing and address services.

```text
 portal (web/, Next.js)                    other hosts (WaterFlex Software)
   | Prisma --> db (portal Postgres)           |
   +------------------ /api/v1 ---------------+
                         |
                 scheduler-service (Spring Boot, Flyway --> scheduler-db)
                   |  calculation-engine (Timefold), embedded
                   |
                   +-- routing-service (GraphHopper), one per metro
                   +-- nominatim (address lookup, optional on the VM)
 portal map UI ------- tiles (PMTiles)
   |
   +-- web /api/map/satellite --> Google Map Tiles API, when GOOGLE_MAPS_API_KEY is set
```

The scheduler owns its database and nothing else connects to it. On the VM it runs as two pools, `scheduler-booking` and `scheduler-daily`, behind the nginx `scheduler-proxy` ([deploy/vm/README.md](deploy/vm/README.md)), and the local Compose stack runs the same three services with the VM's admission, CPU and memory defaults: the proxy ([infra/local-proxy/nginx.conf](infra/local-proxy/nginx.conf)) routes every path by the VM's own [deploy/vm/scheduler-api.conf](deploy/vm/scheduler-api.conf), so an overnight run solves on `scheduler-daily` while the Schedule's road routes and drive times are answered by `scheduler-booking`. The design and its decisions are in [docs/stateless-api-design.md](docs/stateless-api-design.md).

## Repository layout

The top-level paths and what each holds:

- **`calculation-engine/`:** Maven module: the Timefold model, constraints, scoring and the independent route evaluator, shared by the scheduler and the solver service.
- **`scheduler-service/`:** Maven module: the Spring Boot service behind `/api/v1`, its Flyway migrations (`src/main/resources/db/migration`) and its admin commands.
- **`routing-service/`:** Maven module: GraphHopper road matrix, legs and geometry for one metro's prepared map.
- **`campaign-benchmark/`:** Maven module, built only with `-Pcampaign-benchmark`: the Timefold audit benchmark adapters.
- **`scheduler-rs/`:** Cargo workspace: the Rust engine and service that will replace the Timefold search and the Java scheduler. `scheduler-booking` runs them with `SCHEDULER_BOOKING_ENGINE=rs` and `scheduler-daily` with `SCHEDULER_DAILY_ENGINE=rs`; without the setting a pool runs the Java scheduler ([scheduler-rs/README.md](scheduler-rs/README.md)).
- **`web/`:** The Next.js portal: booking, dispatch, technicians, dealerships, time off and the Optimizer Settings page. Prisma schema and migrations are in `web/prisma`.
- **`infra/`:** Map preparation and activation scripts, `map-import` image, routing fixture, experiment and study harnesses, CI helpers and their Python tests, and the [host conformance kit](infra/host-conformance/README.md).
- **`deploy/vm/`:** The production VM's Compose stack, `.env.example` and the local rehearsal override.
- **`experiments/`, `run_experiment.py`:** Tracked experiment configs and datasets; runs are written to `experiments/runs/` (ignored). The launcher's guide is `research/configurable-experiments.md`.
- **`docs/`:** The OpenAPI contract and the runtime, setup and integration docs (see [Documentation](#documentation)).
- **`research/`:** Local only and gitignored: study reports, evidence, explainers, the Timefold audit, the vendored Timefold documentation and the report generators (`research/tools/`).

## Requirements and versions

- Docker Desktop with space for the Nebraska, Iowa and Missouri OSM extracts, the US Census TIGER address file (about 1.9 GB downloaded temporarily per map version; only the ranges near the depots are kept), a GraphHopper graph, Nominatim and PMTiles.
- Java 25 (LTS) to run Maven outside Docker. The checked-in Maven Wrapper (script only, no jar) downloads Maven 3.10.1. CI (`java-version: '25'`) takes the newest Temurin 25 patch; the images (`eclipse-temurin:25-jdk`/`25-jre`) are pinned by digest and move when Dependabot's weekly update is merged ([docs/operations-runbook.md](docs/operations-runbook.md), "Containers and images").
- Rust, CMake, a C++ compiler and `libclang`, only to work on `scheduler-rs/`: `rustup` installs the version `scheduler-rs/rust-toolchain.toml` pins, and the rest compiles the solver the engine carries.
- Node 26 (LTS from 2026-10-28) to run portal checks outside Docker. CI, `web/Dockerfile` (`node:26-alpine`) and `web/package.json` (`engines: >=26`) all use it. The conformance kit still supports Node 22 or newer for hosts.

The main components run at these versions:

| Component               | Version                   |
| ----------------------- | ------------------------- |
| Spring Boot             | 4.1.2                     |
| Timefold Solver         | 2.7.1                     |
| GraphHopper             | 11.1                      |
| PostgreSQL              | 16 (`postgres:16-alpine`) |
| Nominatim               | `mediagis/nominatim:5.3`  |
| Planetiler / go-pmtiles | 0.11.2 / v1.31.2          |

[UPSTREAMS.md](UPSTREAMS.md) records the upstream starting points and their source revisions.

## Local ports

Every published Compose port binds to `127.0.0.1`.

|                  Port | Service                                                                                                                   |
| --------------------: | ------------------------------------------------------------------------------------------------------------------------- |
|                  3001 | Portal (`web`)                                                                                                            |
|                  8000 | Scheduler API (`scheduler-proxy`; `/health` is a booking replica's, `/health/daily` a daily one's)                        |
|           9000 / 9001 | Scheduler management (`/actuator/health`, `/actuator/prometheus`) of `scheduler-booking` / `scheduler-daily`              |
|                  8001 | Routing service                                                                                                           |
|                  8082 | Nominatim                                                                                                                 |
|                  8083 | PMTiles                                                                                                                   |
|                  5433 | Portal database (`db`)                                                                                                    |
|                  5434 | Scheduler database (`scheduler-db`)                                                                                       |
|    8011 / 8092 / 8093 | Second metro's routing, Nominatim and tiles (`docker-compose.metro-paso-robles.yml`, when Hurst Water's region is served) |
| 18082 / 18001 / 18083 | Map preview Nominatim, routing and tiles (`docker-compose.map-preview.yml`, while a new map version is validated)         |
|                 18080 | The VM rehearsal stack's API, when it runs beside this one ([deploy/vm/README.md](deploy/vm/README.md))                   |

## First local setup

Map preparation reads the depot circles from the portal database, so the portal database comes first.

1. Create `.env` at the repository root with `SCHEDULER_RETENTION_DAYS` (see [Scheduler operations](#scheduler-operations)); the scheduler does not start without it.
2. Install the portal's dependencies (`cd web; npm ci`), which the map scripts use.
3. Start and migrate the portal database, then seed it (a new demo database only; normal startup never seeds):

   ```powershell
   docker compose up -d db schema-migrate
   $env:DATABASE_URL = 'postgresql://waterflex:waterflex@127.0.0.1:5433/waterflex'
   cd web; npm run prisma:seed; cd ..
   ```

4. Before upgrading an existing database to multi-depot dealerships, run the [depot owner audit](docs/dealerships.md) instead and resolve every ownerless or multiply owned depot. The migration stops while the audit has rows.
5. Prepare, validate and activate a map version, with `DATABASE_URL` still set, as in [Map versions](#map-versions).
6. Start everything with `docker compose up -d`.

## Normal local updates and restarts

Use `docker compose up -d` for normal updates and startup. The local images are rebuilt with Docker's layer cache, outdated containers are recreated, and idempotent one-shot jobs run before anything uses their output:

- `schema-migrate` runs `prisma migrate deploy` on the portal's database (`db`).
- `scheduler-admin` runs the scheduler's own migrations on `scheduler-db` and creates its login.
- `portal-clients` and `token-bootstrap` give every portal client a scheduler token (see [Public API and tokens](#public-api-and-tokens)).

If a migration fails, the services that need it stay stopped; inspect it with `docker compose ps -a` and `docker compose logs schema-migrate scheduler-admin`.

Use `docker compose up --no-build` only to restart intentionally on the existing local images. For a restart that neither rebuilds nor migrates, use `docker compose restart db scheduler-db routing-service scheduler-booking scheduler-daily scheduler-proxy nominatim tiles web overnight-worker`. Do not run an unqualified `docker compose restart`: it would rerun the one-shot jobs without their dependency checks. `docker compose down` keeps the named volumes. `docker compose down -v` deletes every named volume (`app-db`, `scheduler-db`, `map-data`, `nominatim-db` and `portal-api-tokens`) and is not part of the normal workflow.

### Map versions

Each map is an immutable dated version with its own Nominatim volume, so the serving map is never rebuilt in place. The coverage rules and what validation checks are in [docs/address-and-location.md](docs/address-and-location.md#map-coverage).

1. `./infra/prepare-map.ps1 -Version <version>` (with `DATABASE_URL` set) downloads and checksums the region's state extracts (`-Region <name>`, a spec in `infra/map-import/regions/`, default `omaha`; a region with a clip box keeps only that box of each extract, and `-CoverageCircle lat,lng,radiusMi` replaces the portal depots for a study region), keeps the US Census TIGER address ranges (`TIGER_YEAR`, default 2025) within the depot circles plus the margin (`infra/map-import/filter_tiger.py`), merges the extracts, and builds the tiles and both road graphs (`graph` and `graph-ch-car-v1`) in the `map-data` volume, with a manifest at `/maps/versions/<version>/manifest.json`. It then starts the preview services, whose Nominatim imports into `waterflex-nominatim-preview-<version>` with that version's TIGER file. The import takes substantial time and disk space.
2. After the preview Nominatim finishes importing, `./infra/validate-map.ps1 -Version <version>` writes the validation report that activation requires.
3. Pause booking, then run `./infra/activate-map.ps1 -Version <version>`. It checks the artifacts and report (`map-import check-activation`), removes the preview containers, records `ACTIVE_MAP_VERSION` and `COMPOSE_FILE=docker-compose.yml;docker-compose.map-active.yml` in `.env` so later plain `docker compose` commands keep serving the version, and restarts `nominatim`, `routing-service` and `tiles` on it.

To roll back, restore the `.env.before-<version>` backup the script made (or delete `.env` when there was none) and run `docker compose up -d --no-deps nominatim routing-service tiles`. Keep the previous version and its Nominatim volume until bookings have gone through on the new one, then delete them with `docker volume rm <name>`. The [operations runbook](docs/operations-runbook.md) records which version is active.

A second region, such as Hurst Water's Central Coast, is served beside the active map rather than activated over it: prepare and validate its version with `-Region <name> -Metro <metro-id>`, add `docker-compose.metro-<metro>.yml` to `COMPOSE_FILE`, and set its version (`PASO_ROBLES_MAP_VERSION` for the Central Coast) in `.env`. Its routing, Nominatim and tiles then run as their own services, the scheduler routes each metro on its own graph, and the portal looks up addresses and draws maps with each metro's own services ([docs/address-and-location.md](docs/address-and-location.md#more-than-one-region)).

The TIGER ranges let Nominatim place a house number OpenStreetMap lacks; a match still needs the house number, street and ZIP to agree. Never set `IMPORT_TIGER_ADDRESSES=true`, which makes the image download TIGER data from a third-party server.

## Configuration

### Scheduler operations

The [operations runbook](docs/operations-runbook.md) covers start order, upgrades, health, logs, metrics, retention, backups, scaling levers and failure modes.

- `SCHEDULER_RETENTION_DAYS` (required, 1 to 3650, no default): days the thin store keeps requests, proposals, offers and receipts before the daily purge.
- `SCHEDULER_DB_PASSWORD`: password of the scheduler's database login `scheduler`, a member of the least-privilege role `scheduler_app`, which `scheduler-admin` creates or updates after the migrations. `SCHEDULER_DB_OWNER_PASSWORD` is the owner's password of `scheduler-db`, used only by `scheduler-admin` and `token-bootstrap`. Compose has local-only defaults for both.
- `MANAGEMENT_PORT` (default 9000): `/actuator/health` and `/actuator/prometheus`, never on the API port. Publish it only on a private interface.
- `LOGGING_STRUCTURED_FORMAT_CONSOLE=ecs`: JSON log lines. Either way each `/api/v1` call logs one summary line with its tenant and host `requestId`.
- `SCHEDULER_SEARCH_CAPACITY`, `SCHEDULER_DB_POOL_SIZE`, `SCHEDULER_BOOKING_REFINEMENT_MS` and `SCHEDULER_BOOKING_PUBLISH_RESERVE_MS`: search admission and booking budgets; their defaults and ranges are in [docs/scheduler-policy.md](docs/scheduler-policy.md#configuration).
- `GEOCODING_MODE` and `NOMINATIM_URL`: address lookup for locations sent without coordinates.

`GET /health` on the API port is readiness: 200 when the database, every metro's routing service and the address lookup (when configured) answer within a second, 503 with the failing component otherwise. `GET /health/live` reads nothing.

### Routing

`routing-service` requires a shared bearer token on its `/internal/*` endpoints and refuses to start without one (`ROUTING_AUTH_TOKEN`, at least 32 non-whitespace characters); `/health` stays open. Compose sets a local-only default in both `routing-service` and `scheduler-service`; any other deployment must set its own secret in both. Scripts that call a real routing service directly (`infra/validate-map.py`, `infra/verify-sparse-routing.mjs`, `infra/benchmark-routing-ch.mjs`) read the same variable. The CI fixture router does not check it. `ROUTING_CH_ENABLED` (default true) serves the contraction hierarchy graph and `ROUTING_PARALLELISM` sets the threads per request.

`/api/v1` calculations route through one routing service per metro, listed in `ROUTING_METRO_URLS` as comma-separated `metro=url` entries using WaterFlex Software metro IDs (Compose lists the seeded `metro-omaha=http://routing-service:8001`; the VM adds one service per metro). A request for an unlisted metro fails; it never falls back to `ROUTING_URL`.

## Public API and tokens

The public scheduling API lives under `/api/v1/` and is the scheduler's only interface. Each call needs a per-client bearer token. The contract is [docs/api/openapi-v1.yaml](docs/api/openapi-v1.yaml) (version 1.12.0), [docs/integration-guide.md](docs/integration-guide.md) shows a host how to use it, the [scheduler sandbox](docs/host-sandbox.md) runs it on a developer's machine, and the [host conformance kit](infra/host-conformance/README.md) checks a scheduler against it.

Tokens are issued by the scheduler's own command line, as the owner of its database: `docker compose run --rm scheduler-admin --command=issue-token <tenantId> "<tenant name>" "<token label>"` (the token is printed once and only its SHA-256 digest is stored), plus `--command=revoke-token <tokenId>`, `--command=list-tokens <tenantId>` (IDs, labels and dates, never a token), `--command=list-tenants`, `--command=disable-tenant <tenantId>` and `--command=enable-tenant <tenantId>`. Outside Compose, run `java -jar scheduler-service.jar --command=...` with `JDBC_DATABASE_URL`, `DATABASE_USER` and `DATABASE_PASSWORD` set to the owner's connection. `GET /api/v1/whoami` returns the tenant a token belongs to.

The portal uses one token per client, for the tenant with the same ID. Set it as `SCHEDULER_API_TOKEN_<CLIENT ID>` (uppercase, hyphens as underscores) in `portal-api-tokens.env` at the repository root, for example `SCHEDULER_API_TOKEN_DEFAULT=wfs_...`. Local Compose does this for you, because the scheduler never reads the portal's database: `portal-clients` writes the portal's client list to the `portal-api-tokens` volume, and `token-bootstrap` (`--command=bootstrap-local-tokens`) gives every client a token file there, which the portal reads from `SCHEDULER_API_TOKEN_DIR` when the variable is unset. A token file the scheduler accepts is kept; a missing or unknown one is reissued. For a client created after `up`, run `docker compose run --rm portal-clients && docker compose run --rm token-bootstrap`. `LOCAL_TOKEN_BOOTSTRAP=false` turns this off; production never enables it. The portal checks each token's tenant before using it, never stores tokens, and refuses to book for a client without one. The sidebar shows whether the active client is connected, and why not.

## Portal

### Clients and Optimizer Settings

The portal schedules for one or more clients, chosen in the sidebar. Each client's dealerships, depots, technicians, customers and bookings are kept apart, and existing data belongs to the client `default`. With `DATABASE_URL` set, add a client from `web/` with `npx tsx scripts/create-client.ts <clientId> "<client name>"`. Two clients may serve the same metro.

Each client runs on its own clock, the time zone of its main dealership: the metro of the first depot of its first dealership. A metro's time zone is the zone at its depots' pins (`web/lib/timeZone.ts`, an offline boundary table), so a new region needs no zone setting, and states that span two zones are split correctly. Every depot of a client must be in that zone, and the Branches page refuses a pin in another one. Shifts, time off, lunch, overnight run times, "today" and the 06:00 route cutoff all follow this clock.

The **Optimizer Settings** page has a tab each for **Booking** (offers per search, 1 to 4; arrival window; a fixed or dynamic booking horizon), **Routing and Costs** (regular and overtime pay, mileage, fairness budget, travel and arrival buffers, search method and times), **Lunch Break** and **Overnight**. Beside each group of settings, a made-up example shows what they do as they are typed; it never shows the client's own schedule. Each tab is saved on its own, under its own version, so two people on different tabs never block each other. The portal sends Booking and Routing and Costs with the client's `/api/v1` calculations, together with a snapshot of only that client's technicians and appointments (`web/lib/clientSnapshot.ts`). A new client has no settings, and nothing is calculated for it, until its first save, which holds both of those tabs. Only the returned offers hold capacity, and limited availability can yield fewer offers, including none.

The portal runs each client's overnight optimization itself: the Overnight tab of Optimizer Settings turns the nightly run on or off, sets its one run time and has **Run Now**, and the `overnight-worker` service, which `docker compose up` starts with the portal (or `npm run overnight:worker` in `web/`), does the work. While a run waits or goes, that tab shows its days and which one it is on, and says how the run ended if it ends while the page is open. A waiting or running run can be cancelled there or on the Optimize page; days already proposed stay for review. Overnight improvements wait on the dispatch board for a dispatcher to apply them. The Optimize page lists the latest run's days in each metro, from the first day not yet past its 6 a.m. cutoff, and says when the run started; the list stays open while a plan waits for a decision and folds once every plan is decided. While plans wait, the Optimize link in the Work Orders menu shows how many, on every page, and the Work Orders icon carries the count from another section. A run proposes the days with a visit booked, starting the day after it runs: the day it runs on freezes at 6 a.m., before a dispatcher could review a plan for it. As a run deals with each day it retires the plan an earlier run left waiting for it, and when it finishes it retires the rest, so only the latest run's plans are reviewed; a day the run failed on keeps its earlier plan. Overnight runs re-optimize booked days only: work orders in Unassigned are placed by a dispatcher. See [docs/stateless-api-design.md](docs/stateless-api-design.md#portal-as-a-client-decided-2026-10-08).

Every portal page that shows shared data follows changes made elsewhere by itself, without a reload: the Schedule calendar and map, the Optimize board's routes and Overnight Plans, the Optimize link's count, Technicians, Time Off, Branches, Optimizer Settings (with its lunch rule and overnight runs), Reason Codes, Accounts, Follow-Up, Recurring with its templates, and the Help Center. Deferred database triggers announce each committed change with Postgres `NOTIFY` and a topic (migrations `20261221120000_portal_live_changes` and `20261222120000_portal_live_version`), and move the client's live version (`portal_live_version`) once per transaction. Each portal process holds one listening connection, and `/api/live` streams the active client's hints to the browser as server-sent events, one stream per visible tab. A hint only prompts the page to ask for its version and reload when that differs, so a lost hint cannot show wrong data: most pages ask `/api/live/version` for the client's version, and the Schedule and Optimize pages ask finer ones (`/api/schedule/version`, `/api/overnight/version`) that skip changes to other days. The same check also runs on tab focus and on a timer, every 60 seconds while the stream is connected and every 20 while it is not, which also brings the 6 a.m. cutoff. A page that is busy (a drag, a save, an optimization or an approval in progress) applies the change once it finishes. A form being edited is never overwritten: untouched, it takes the new values; edited, it keeps what was typed, says the values changed elsewhere and offers Load Their Changes, and saving waits until the user does. The booking settings, the routing settings and the lunch rule are each also refused by the server when saved over a newer change to them. A proxy put in front of the portal must not buffer `/api/live`.

### Views

Every page opens in one frame drawn after the WaterFlex developers' design: an icon rail of sections (Customers, Work orders, Technicians, Branches, Settings, Booking test where enabled, and the Help Center at its foot), a top bar with the dealership menu, and the open section's menu. The arrow at the foot of the rail opens it to show the sections' names over the page, so no page changes width. The pages' old addresses (`/schedule`, `/book`, `/dispatch`, `/dispatch/follow-up`, `/time-off`, `/dealerships`, `/settings`) redirect to the ones below.

- `/customers`: finds one of the active client's WaterFlex accounts by account number, name, address, phone or invoice number. While a customer is open the search moves to the top bar and the section menu lists that customer's pages. The same search is in the top bar of every Work Orders page and of the Help Center. See [customers](#customers).
- `/customers/<account number>`: the customer board: contact details and remark, the cards chosen under Customize Board (kept in this browser), tasks and the activity log. Its pages are `billing` (balances, delinquent notices, invoices with a sheet each to print, statements and documents), `deliveries`, `work-orders` (every work order, each with a sheet to print, and the customer's recurring work orders, which are added, changed and ended there), `map` (the address and the customers near it, by what they have, or everyone with View All), `services`, `transactions` (filtered, printed or exported as CSV), `equipment`, `details` and `tasks`.
- `/work-orders/schedule`: the work orders calendar. Calendar (the default, one day opening on today), Map View and Dual View (the day calendar beside the map) share one filter bar (work order type, reason code, status, city or ZIP) and a head row with the day stepper and the technician picker, which hide work from view without changing how places are worked out. A visit's details and the job being placed show its work order (reason codes, time allotted, type, purchase order, call first, customer request and message to the technician), which the dispatcher can edit; a job still waiting can also change its reason codes and time allotted, from Edit work order in the Unassigned column, which opens it in the new work order popup filled in (its customer and address shown, not changed there), while a booked visit keeps the ones its day was planned with. The day view puts technicians in columns on one time axis, paged a day at a time, with Unassigned as its first column; it has no legend, since the Reason Code filter lists the codes under their categories with each one's color. On today, a thin red line marks the metro's current time, starting from a red dot on the time axis, and each hour's label sits on its hour's line. It shows approved time-off blocks, promises and reasoned cancellation. Jobs waiting in the Unassigned column and new jobs are placed, and appointments moved, by dragging onto a route: one call to `POST /api/v1/routes/insertions` per job and week shows the drive every gap adds and the half-hour starts that hold, and Save rechecks with fresh facts. A waiting job also runs the booking search (`/api/book/refresh`) when it is opened, under the dealer's booking settings and from tomorrow on, and lists its offers as Recommended times above the places by hand; Book confirms one (`/api/book/select`) and resolves an open follow-up, and the held times are released when the card is cancelled or the job is placed by hand. Only today and later days are offered; a place on today saves only after the dispatcher acknowledges that the technician will be contacted. A move to another day or arrival window is marked as a dealership policy violation and saves only after the dispatcher acknowledges it (recorded in `appointment_window_change`). Enter saves a picked place that breaks no policy; a place on today or a changed promise is saved only by clicking Save after its acknowledgement. After a save, a note in the bottom right names the customer and offers Undo for five seconds, with a bar that counts down; Ctrl+Z (Cmd+Z on a Mac) undoes the last save for as long as the portal allows it, ten minutes, unless the schedule on those days changed since.
- `/work-orders/optimize` (Optimize, under Schedule; `/dispatch` leads here): route review and optimization proposals. A preview optimizes only the active client's routes through `/api/v1/daily/proposals`, and applying it writes the proposal only if none of its technician-days changed since. The figures compare the current plan with the new one: estimated cost, drive time, distance, and how much of their working time the busiest technician works. Savings Left says how much another plan could still save at most, or None when no plan costs less; it is there when the scheduler worked out `costLowerBoundCents`, until the plan is decided or the day changes. The proposal's changes sit beside the map by technician.
- New work order, on the schedule (the New work order button in the title row, a double click on open calendar time, or `/work-orders/schedule?new=1`, where `/work-orders/new` and `/book` now lead; from the Map View the button opens the calendar): a popup with three columns that does not scroll. It takes a work order for a WaterFlex account, at the account's address and WaterFlex's coordinates without a lookup, or for a typed address, looked up as soon as the street, city, state and ZIP are complete and pinned on the map in the window, which opens straight on the pin. The phone takes a 10-digit number and is shown as (402) 555-0142. One to three reason codes, each found by typing part of its name or code, suggest the time allotted, which the dispatcher can change, and the work order keeps its type, purchase order, call first and one note, the customer request. Find times takes it in (`POST /api/schedule/placement/job`) and shows the booking service's recommended times where the map was; Book appointment confirms the one chosen. Place it myself hands the job, with the times still held, to the Unassigned column to be placed as any waiting job is. Every field stays editable: a new address brings the map back and is taken in as a new job, the first discarded; new codes or a new time give the held times back and ask for Find times again; other details are saved with whatever is done next. Closed once saved, it asks whether to keep the job in Unassigned or discard it (`DELETE /api/work-orders/<jobId>`, which cancels a job still waiting), and gives the held times back either way. Before any times are found, Place it myself takes the work order in and hands it to the Unassigned column the same way, which asks the booking service there. Only when no location can be confirmed (an account WaterFlex has no coordinates for, an address with no match, or the map or lookup out) does Request follow-up stand in its place, taking it in without a location. See [address matching and booking location](docs/address-and-location.md).
- `/work-orders/recurring`: the due recurring visits by how far each customer is: Not Notified, Waiting for Reply, No Response, Booked and Completed. Notify customers, log calls, book or skip a visit, cancel a scheduled send, and export a call list. Sending is off. See [recurring outreach](#recurring-outreach).
- `/work-orders/recurring/templates`: presets for the services a client repeats, opened with View Templates. See [recurring templates](#recurring-templates).
- `/branches`: create an organization, then add its metro depots and their route policies. See [dealerships and depots](docs/dealerships.md).
- `/technicians`: create technicians at a depot and schedule same-dealership depot moves by service date. Home lookup searches the full address, then retries without the state filter. Only candidates whose country, ZIP, city or town, street, and house number and state when present agree are used; the best house result is selected, with a street-only result as fallback. An unchanged house pin can be used directly; a moved house pin needs map confirmation within 250 meters of its geocoder result, and a street-only candidate within 100 meters of its street bounds. Every home pin must be inside the depot metro's service area, and the server repeats these checks on create.
- `/dispatch/testing`: local Compose sequential booking runs that book through the current booking search and show each booked day's road routes. Compose enables it; set `LOCAL_BOOKING_TESTS=false` to opt out. Other environments stay disabled unless they set `LOCAL_BOOKING_TESTS=true`. See [sequential booking tests](docs/sequential-booking-tests.md).
- `/dispatch/availability`: reason code category qualifications and date-specific shifts, which the portal saves itself.
- `/work-orders/outstanding`: scheduled visits whose planned time has passed, waiting for their review. See [reviewing work orders](#reviewing-work-orders).
- `/work-orders/archive`: completed work orders by technician, type and date, 50 to a page, with a CSV of every one that matches and a printed page.
- `/work-orders/follow-up`: pending and contacted requests without a promised window.
- `/technicians/time-off`: local demo technician selector, request history and staff approval queue. The selector does not authenticate a technician.
- `/settings/optimizer`: Optimizer Settings for the active client; `?tab=` names the open tab (`booking`, `routing`, `lunch` or `overnight`). The old `/settings/solver` leads there.
- `/settings/reason-codes`: the active client's reason codes under their categories. Add, rename, recolor, reorder or delete a category; add a code; change a code's label, category, minutes and buffer; retire or restore it; or tick several codes and move them together.
- `/settings/result-codes`: the active client's result codes, what a visit ended in: add a code, change its label, retire or restore it. A client starts with none, and a work order cannot be finalized without one.
- `/settings/accounts`: the active client's WaterFlex accounts, how many lack coordinates, the last import, and a search.
- `/help`: the Help Center. Its form keeps feedback with the active client (`portal_feedback`) and lists what was sent; nobody is emailed.

### Customers

A customer is a WaterFlex account. WaterFlex's own fields are read-only in the portal, because each import overwrites them; what the portal adds is kept beside them: a remark, a corrected phone and email (which win over the imported ones) and contact opt-outs in `account_profile`, tasks in `account_task`, and what happened in `account_activity`. The portal has no logins yet, so tasks and activity carry a typed name. A finished repeating task makes the next one, due one interval after it was due. Customers booked from a typed address have no account, so they appear only under Work orders.

Leaving a customer for another section and pressing the Customers icon opens the same page again, with its view, scroll position and folds (`web/app/customers/CustomerPlace.tsx`). The place is kept per dealership in the browser tab (`sessionStorage`). Within Customers the icon opens the search, which forgets it.

Work orders and deliveries can be added from a customer's page:

- **Add Work Order:** takes the job in as three numbered steps, each ticked once it is done: the customer, filled in from the account and changed with Edit; the work order; and its appointment time. How long it takes is not asked: the reason codes' minutes are added up, and the buffer is planned with them and never shown. The work order type is chosen from Rental, Warranty and the types the dealership already uses, or typed. Beside the steps is the nearest branch's day, drawn by the Schedule's own grid with its drive times, lunches and time off. Find Times saves the job and finds its places as the Schedule does for a waiting job (`POST /api/schedule/placement`): it opens the best place's day, looking in the next week once when nothing fits this one, and stripes the places in the technicians' columns, each with the drive it adds. The same times are listed in the third step beside the date each falls on, the arrival window first, and Next Week finds another week's. A time is picked from the list, by a click on the calendar, or by dragging the work order's card, over the times, onto a technician, and can be picked up again until Book Appointment books it (`/api/schedule/placement/save`), which checks it once more, since nothing is held meanwhile. Dropped where nothing holds, the visit goes back to the place it had, and the calendar shows where it was dropped and why it cannot be there. Only the new work order can be dragged; other visits are shown and stay put. No visit is booked for today here: the calendar starts on tomorrow, and a same-day visit is placed on the Schedule, which asks the dispatcher to acknowledge that the technician will be contacted. Changing the reason codes clears the places and asks for Find Times again. Escape and the X at the window's top right close it: with something typed it asks first, and after the job was saved it asks whether to keep it in Unassigned or discard it. An account without coordinates can only be sent to follow-up. The work order's sheet can show the customer's current balance (`job.showBalance`), as of the day it is printed.
- **Add Delivery:** is kept in the portal only, and WaterFlex is not told. It has the source `PORTAL` and a number of its own (`P1001` and up), so an import never changes it, and it can be removed from the Deliveries page. Products and prices come from the imported products and the customer's own prices; a client with no imported products types them. The portal has no tax rates, so the tax on a taxed product reads Not Known and the ticket shows its total before tax.

The default client (Omaha) can be given 40 fictional customers, numbered `DEMO-1001` onward and marked Demo Data, with past work orders and their reviews, result codes, reason codes in six categories, recurring work orders with their templates and outreach, tasks, activity and every kind of customer data below. Its latest six visits are left outstanding. The script runs by hand only, needs `DATABASE_URL` set to the portal database, and refuses every other client. A second run changes nothing, and `--remove` deletes them again, keeping any that someone has added to. The client's own four reason codes are sorted into the demo's categories only while nobody has sorted them. No demo visit is today or later, so scheduling and optimization never see one.

```powershell
$env:DATABASE_URL = 'postgresql://waterflex:waterflex@127.0.0.1:5433/waterflex'
npx tsx scripts/seed-demo-customers.ts --client default
npx tsx scripts/seed-demo-customers.ts --client default --remove
```

On macOS or Linux, set it with `export DATABASE_URL='postgresql://waterflex:waterflex@127.0.0.1:5433/waterflex'` instead.

### Reviewing work orders

A scheduled visit becomes outstanding when its planned end passes. Review & Finalize records what was done in three steps, and each Continue saves the whole review as a draft:

- **Repair Update:** the actual start and end (never filled in from the plan unless Use Planned Times is pressed), one to three result codes and the technician's notes.
- **Equipment Update:** what was serviced, from the customer's equipment or typed, with its condition, purchase date, price, warranty period and vendor invoice number.
- **Transaction Update:** parts and charges at the customer's prices. The tax on a taxed product reads Not Known, as on a delivery.

Finalizing moves the job from `SCHEDULED` to `COMPLETED`, which puts it in the archive, and makes the visit the last one of each recurring series it is counted for, so the next is due from that day. A series is offered when one of the work order's reason codes is the series' first code, or when the visit was reserved or booked for it. A visit that is not counted for the series it was booked for leaves that due date open again. Finalizing does not mark the technician's day as changed, so a plan already made for it stays valid. There is no way to reopen a finalized work order in the portal. The review is kept in `work_order_review` and its tables; WaterFlex is not told of it, its equipment records do not change and it is not asked to bill the charges.

### Customer data import

What WaterFlex knows about a customer beyond the account is imported from CSV files, one kind at a time. `customer_data_import` records each client's last import of a kind, so a page can tell a kind that was never imported ("Invoices have not been imported for this dealership yet.") from a customer who has none. A missing amount is shown as "Not given", never as `$0.00`.

```powershell
npx tsx scripts/import-customer-data.ts --client <client-id> --kind <kind> --file <path>
npx tsx scripts/import-customer-data.ts --columns
```

Import accounts first, then the kinds in this order, since later ones name earlier ones: `products`, `billing`, `balances`, `invoices`, `invoice-lines`, `documents`, `deliveries`, `delivery-lines`, `services`, `service-stops`, `transactions`, `equipment`, `prices`, `price-breaks`, `deposits`, `custom-fields`. `--columns` lists each kind's columns, which of them are needed and how their values are read. A row that cannot be read, or that names an unknown account, is skipped and listed; the rest are stored, and importing a file again changes nothing. The columns are the portal's own, as there was no WaterFlex export of this data to follow: a real one will need its column names mapped in `web/lib/customerImportCore.ts`.

Two things are left out on purpose. A tax ID keeps only its last four digits, and web passwords are neither imported nor shown. Statements and documents are listed by name and date; the files stay in WaterFlex. Emailing an invoice or a history is drawn but disabled until email is set up.

### Booking and cancellation API

`POST /api/book` takes an idempotent `requestId` with the customer, either a typed address or a WaterFlex `accountNumber`, and the work order (`serviceCode` as its first reason code, up to two `extraReasonCodes`, an optional `durationMin` and the work order fields). It returns `{jobId, offers}` or a pending follow-up reference; empty capacity is recorded as `NO_CAPACITY`. Up to the client's offers per search share one ten-minute expiry. The scheduler validates overlapping sibling holds as a set, reuses an unexpired set on retry, and returns fewer choices when the configured maximum cannot be reserved. `POST /api/book/refresh` supersedes the set and releases its holds in one transaction. `POST /api/book/release` takes `{jobId, offerId}` and releases every sibling hold; it is safe to retry, an offer from another job conflicts, a stale set cannot release a newer one, and a scheduled job cannot be released. `POST /api/book/select` rechecks the chosen option, creates the appointment, releases its siblings and returns the appointment reference and promised window. A retry of the same selection returns that appointment; a different selection conflicts.

`POST /api/schedule/appointments` requires an appointment ID and a reason. Cancellation is idempotent, keeps the appointment and reason as history, and frees its capacity. Before the scheduling cutoff the remaining technician route is recalculated while preserving promised windows; at or after it, the other visits stay as planned. The cutoff is **6 a.m. on the service day, on the client's clock** (the time zone of its main dealership, America/Chicago for Omaha), and it also applies to optimization preview and apply, time-off analysis and approval, and date-specific availability edits. Service dates stored as midnight UTC are calendar keys; the portal displays their UTC date component and interprets shift and absence minutes in the client's time zone, including daylight-saving transitions.

### Reason codes and WaterFlex accounts

Reason codes are WaterFlex's complaint codes, kept in the `service_catalog` table. A work order names one to three: the first is `job.serviceId`, which the scheduler matches technician qualifications on, and the second and third are rows in `job_reason_code`. The codes' own minutes, summed, are the time allotted (`job.allottedMin`), and the dispatcher can allot another from 1 to 720 minutes (`job.durationOverridden`). The portal shows only those minutes. The codes' buffers are added to either one without being shown, rounded once, to give `job.durationMin`, which the scheduler plans with and which a visit's start and end are apart: 60 minutes with a 15% buffer are planned as 69. `job.suggestedDurationMin` is what the codes alone would plan. Work orders from before `allottedMin` was kept (migration `20261223120000_job_allotted_minutes`) keep their planned time, and show it where the minutes behind it are not known. The scheduler contract is unchanged.

A client sorts its codes into categories of its own (`reason_code_category`: a name, one of ten colors, and an order; [web/lib/reasonCodeCategories.ts](web/lib/reasonCodeCategories.ts)). The category of a work order's first code gives it its color on every page and names its tag. It is also the unit a technician is qualified for: the Technicians page shows one chip per category, and a technician holds every code of a category, retired ones included, or none of it. The scheduler still matches qualifications code by code, so a code added to a category, in Settings or by an import, is given to every technician who holds the category. A code in no category is drawn in gray as Uncategorized and is qualified on its own. The migration `20261223100000_reason_code_categories` gave each client one category for each first character of its codes, with the color and technicians that character already had.

Moving a code to another category gives it the technicians of that category, and takes it from those who are not in it. A category nobody is qualified for takes the technicians of the first code moved in, so a code is never left with nobody. When a booked visit would lose its qualified technician, the move is not made and Settings lists the visits: either those technicians are qualified for the whole category, or the codes stay where they are. A category that still has codes cannot be deleted.

WaterFlex accounts are a local copy of WaterFlex's account export (`account`), read only through `web/lib/accountLookup.ts`, so reaching WaterFlex's own databases later replaces that one module. A work order for an account takes the account's address and WaterFlex's coordinates (`geocodePrecision` `WATERFLEX_ACCOUNT`) and checks them against the client's service area. An account without coordinates can only be sent to follow-up, and its work order keeps no location. In the new work order popup the account search offers at most five matches, in a list over the form, and choosing one fills the first and last name (the account's name split at its last word, or at a comma for "Last, First"), phone and email. A field is filled only when it is empty or still holds what the previous account filled, so what the dispatcher typed stays.

Both lists are loaded from CSV files in `web/`. The account export keeps WaterFlex's column names (`account_number`, `house_number`, `street`, `city`, `state`, `postal_code` or `zip`, `lattitude`, `longitude`, and optionally `line2`, `name`, `phone` and `email`); the reason code file has `code`, `label`, `minutes` and optionally `buffer_pct`, `history_count` (how often the code led a visit in the client's history, which the sequential booking test draws by) and `category` (the name of the code's category, made when the client has none of that name). A client with no categories, and none in the file, gets one for each first character of its codes. A code whose move would strand a booked visit stays where it is and is listed. Reason codes belong to a client, like its accounts: two clients may use the same code for different work, and each import reads and changes only the named client's rows. Each import adds new rows, updates known ones and lists the rows it skipped.

```powershell
npx tsx scripts/import-reason-codes.ts --client <client-id> --file <reason-codes.csv>
npx tsx scripts/import-accounts.ts --client <client-id> --file <accounts.csv>
```

### Second client: Hurst Water

Hurst Water, a dealership in Paso Robles, California, is the portal's second client, with its own clock (Pacific), branches (Paso Robles, Santa Maria and Grover Beach), technicians, reason codes and accounts. Its region is the Central Coast map (`metro-paso-robles`), served beside Omaha's. Its accounts and reason codes come from the dealer's work order history, which holds customer addresses: keep the history file and everything made from it under the gitignored `.scratch/`, and never commit them.

With the Central Coast map served and the import files in place, `docker compose up` runs both clients. The overlay `docker-compose.metro-paso-robles.yml` serves the map and adds a one-time `hurst-water-setup` service: on the first start it creates the client, its branches and technicians from [web/scripts/clients/hurst-water.json](web/scripts/clients/hurst-water.json), imports `reason-codes.csv` and `accounts.csv` from `HURST_WATER_DATA_DIR` (default `.scratch/hurst`), and qualifies the technicians for the imported codes ([web/scripts/seed-client.ts](web/scripts/seed-client.ts)). It runs before `portal-clients`, so `token-bootstrap` issues the client's scheduler token on the same start. Later starts change nothing, so codes edited in the portal keep their edits; run the import scripts below to load a new file on purpose. A missing file is named in the service's log (`docker compose logs hurst-water-setup`) and the client is set up without it.

To set a machine up once, prepare and validate the Central Coast map version `<version>` with `./infra/prepare-map.ps1 -Version <version> -Region central-coast-ca -CoverageCircle 35.29,-120.563,90` and `./infra/validate-map.ps1 -Version <version> -SkipDepotCoverage`, never activate it, and remove the preview services, whose Nominatim volume the overlay takes over. Then add the overlay to `.env` (`COMPOSE_FILE` gains `;docker-compose.metro-paso-robles.yml`, and `PASO_ROBLES_MAP_VERSION=<version>`), put the two import files in `.scratch/hurst`, and start the stack:

```powershell
docker compose -f docker-compose.yml -f docker-compose.map-preview.yml rm -sf nominatim-preview routing-preview tiles-preview
docker compose up -d
```

The import files are made from the dealer's history with the Central Coast Nominatim running. From `web/`, export its TIGER address ranges and turn the history into the two files; to load a new file into a client already set up, run its import with `DATABASE_URL` set to the portal database (`postgresql://waterflex:waterflex@127.0.0.1:5433/waterflex`), which adds new rows and updates known ones.

```powershell
docker compose exec -T -u postgres nominatim-paso-robles psql -d nominatim -c "\copy (select p.name->'name' as street, t.startnumber, t.endnumber, t.step, t.postcode, round(ST_Y(ST_Centroid(t.linegeo))::numeric, 6) as lat, round(ST_X(ST_Centroid(t.linegeo))::numeric, 6) as lng from location_property_tiger t join placex p on p.place_id = t.parent_place_id where t.postcode ~ '^[0-9]{5}' and length(t.postcode) = 5 and p.name ? 'name') to stdout with csv header" > ../.scratch/hurst/tiger-ranges.csv
npx tsx scripts/prepare-waterflex-history.ts --history ../wohistory.csv --out ../.scratch/hurst --nominatim http://localhost:8092 --tiger ../.scratch/hurst/tiger-ranges.csv
npx tsx scripts/import-reason-codes.ts --client hurst-water --file ../.scratch/hurst/reason-codes.csv
npx tsx scripts/import-accounts.ts --client hurst-water --file ../.scratch/hurst/accounts.csv
```

The history has no customer names or ZIP codes. Each account gets a generated, fictional name, a phone number in the reserved 805-555-01xx range and an `example.invalid` email, the same on every run. Its ZIP is that of the house at its pin, or of its street address when it has no pin, from the Central Coast Nominatim, or failing that from the TIGER address range holding the house. Where OpenStreetMap and the TIGER range for the same house disagree, the Census ZIP is used, since OpenStreetMap's house postcodes include typos (92465 for 93465) and PO box ZIPs. An account whose ZIP cannot be found is left out, never given a guessed one. `problems.txt` lists both, and each kept ZIP that no Census range in the region uses, for review. A reason code's minutes are its usual scheduled duration in the history and its `history_count` is how many visits it led. Choose Hurst Water in the sidebar's client menu.

### Recurring work orders

A recurring series (`recurring_series`) is a WaterFlex account's repeating service: its reason codes (the first in `serviceId`, the second and third in `recurring_reason_code`), work order type, interval in weeks or months, start date and last visit. Its next due date is worked out, never stored: the last visit plus the interval, or the start date before any visit. A skipped due date (`skippedDue`) moves the next one an interval on from it, unless a later visit moves it further. A series that was ended, or whose end was reached, is no longer due. Its branch is the nearest depot whose metro's service radius reaches the account, the rule booking uses; an account without coordinates has no branch.

A reservation (`reservation`) is a technician's time that was once set aside for a due visit. The portal no longer makes them, and the scheduler never saw them. Those still open are shown on their customer's row under Recurring, whatever window is chosen. Book takes the work order in through the account intake, and its link opens the Schedule on the reserved day to place it. Release gives the time back for good.

Series are made on the customer's Work Orders page, or loaded from a CSV file in `web/` with `account_number`, `reason_code` (or `complaint_1_c`), optionally `reason_code_2` and `reason_code_3`, `work_order_type`, `every` with `unit` (weeks or months), `start_date` and optionally `last_visit_date`. The accounts and reason codes must be imported first.

```powershell
npx tsx scripts/import-recurring.ts --client <client-id> --file <recurring.csv>
```

### Recurring templates

A template (`recurring_template`) holds what a repeated visit is: its work order type, one to three reason codes, time allotted, customer request, call first, whether the ticket shows the balance, and how often it repeats. New Recurring Work Order on a customer's Work Orders page fills these in from a template, or starts without one, and adds what is the customer's own: the first visit's date, a purchase order, a preferred technician and time, and an end, which is never, a date, or a number of visits. The preferences are shown in the outreach history; they do not limit a booking.

A series keeps its own copy of the template's values and the names of those changed for that customer (`ownFields`). Saving a template writes its new values to every running series made from it, except these. Work orders already booked and series that ended keep what they had. A changed series gives back a reservation that no longer matches its due date.

- One customer has at most one running series for each first reason code, so a second one is refused, and so is a template whose new first code would give a customer two.
- A template in use can be retired, which leaves its customers as they are and takes it out of the list for new ones. Only a template that no series was ever made from can be deleted.
- Each visit is due one interval after the last one was done, not on fixed dates, so a late visit moves the next one. The dates in the visit plan assume each visit is done on its day.
- Finalizing a visit counts it toward an end after a number of visits. The last one finishes the series, and the same service can be started again in its place.

### Recurring outreach

The Recurring page (`/work-orders/recurring`) follows each due date of a series, a cycle (`outreach_cycle`), from telling the customer to the finished visit. A cycle's row is made when something first happens for it. Which tab it is in is worked out from its messages (`outreach_message`), calls (`outreach_event`) and work order (`web/lib/outreachCore.ts`), never stored, so a cancelled visit or a passed day moves it by itself.

- **Not Notified:** due within the chosen window, 30 to 90 days ahead, and nobody reached the customer. A series due later than that is found on its customer's Work Orders page. A notice recorded while sending is off, or a call without an answer, leaves them here.
- **Waiting for Reply:** the customer was really contacted, by a sent notice or a logged call that got through, within the last three days or with a reminder still to come. A notice that failed is listed here as a delivery problem, and one still to go out under the time it is scheduled for.
- **No Response:** contacted, with no booking after that.
- **Booked:** the due visit has a work order, from here or from a reservation. Those not on the schedule yet, in follow-up, or waiting for their review are listed first.
- **Completed:** the visit was finalized, skipped, or ended with its plan.

Sending is off: no text or email provider is set up, so notifying customers records each notice as Not Sent, says so, and contacts nobody. `web/lib/messageSender.ts` is the one place a provider plugs in. Notices recorded before that are never sent afterwards, and demo customers are never written to. Reminders and sends at a later time are drawn but disabled, and need a job of their own besides the provider. A notice goes to the phone and email the customer's details give, corrected ones first, and never against an opt-out. Each service has a standard message that can be reworded for the client (`message_template`); it asks the customer to call, as there is no page for them to book on.

A scheduled send can be cancelled for one customer or for all that go out at the same time. The history keeps who did it (`SEND_CANCELLED`, from migration `20261223110000_outreach_send_cancelled`), and a customer who was not contacted before is back under Not Notified. It is refused for a notice that already went out or was cancelled by someone else.

Book Visit for Customer opens the Add Work Order window filled in from the plan, on the day the visit is due or tomorrow when that is later, and ties the work order to the due date. A time allotted on the plan is used without being shown, for as long as the visit keeps the plan's reason codes. Every action names the due date it is for and is refused when that date moved on or its visit was booked meanwhile, so two people cannot book or skip the same visit.

### Time off and repair

The `/technicians/time-off` form applies the same local start and end times to every date in its inclusive range. Requests need a reason, a future start, a valid interval and at most 31 dates, and may not overlap a pending, ready or approved interval for the same technician. Pending requests do not reduce booking capacity. Staff can retry a failed analysis or deny any unapproved request; denial frees its intervals. Approved requests cannot be denied. The technician selector and staff controls are local demo controls without authentication.

The portal analyzes a request one day at a time through `/api/v1/repairs/proposals` and stores a report across all requested dates. A repair may reassign and reorder visits, subject to existing promises, qualifications, working limits, approved absences and routing validation. Partial-day absences split a shift into separate working intervals, with travel home before each absence and a new departure afterward. A feasible request whose **first affected date is at least 14 local calendar days away** is applied automatically, even when modeled cost rises; a closer one stays `READY` for staff approval. Any frozen date keeps the whole request pending for coordination. The report records daily and total before and after paid, overtime, drive and waiting minutes, distance, modeled cost in cents and reassigned jobs. Approval commits each day's repair at the scheduler, then writes the request with a compare-and-set on every changed technician-day. No email or SMS is sent.

### Scheduling policy and route quality

The independent `RouteEvaluator` checks exact appointment coverage, qualifications, promises, absences, route timing and technician limits. Booking offers only arrangements that add no overtime and ranks them by incremental operating cost, using capacity-weighted workload fairness only to break exact cost ties. Daily optimization minimizes overtime and cost in a reference phase, then allows fairness improvements within the client's fairness budget. Preview and apply reject any proposal with overtime, including one that only reduces it. Cost is rounded once to cents after aggregating regular paid minutes, overtime and mileage; it is modeled operating cost, not a customer price or payroll. The full policy, numeric contract and configuration are in [docs/scheduler-policy.md](docs/scheduler-policy.md).

The routing service's `/health`, `/internal/matrix`, `/internal/legs` and `/internal/route` responses carry `routingIdentity`, a SHA-256 fingerprint of the prepared graph and configuration; a mismatched expected identity returns HTTP 409. The scheduler normalizes coordinates to five decimal places, batches missing directed pairs, coalesces shared requests and rejects malformed responses. Proven unreachable legs are cached; routing outages are not, and there is never a straight-line fallback. The dispatch map renders the road `LineString` features from `/api/dispatch/geometry` and keeps stop markers with a clear message when geometry is unavailable. Jackson tree objects must not cross that HTTP boundary: the routing parser uses Jackson 2 while Spring MVC uses Jackson 3.

## Quality gates

These match what CI runs ([docs/ci-runtime.md](docs/ci-runtime.md)). On Windows, set `$env:JAVA_HOME='C:\Program Files\Java\jdk-25'` and use `mvnw.cmd`.

```powershell
# Java: javac, then the strict ECJ nullability gate (docs/nullability-remediation.md)
./mvnw -Pcampaign-benchmark clean verify
./mvnw -Pcampaign-benchmark,nullability clean verify

# Timefold FULL_ASSERT campaign (solver-assertions.yml; NON_INTRUSIVE_FULL_ASSERT and PHASE_ASSERT are the other modes)
./mvnw -pl scheduler-service -am -Psolver-assertions test -Dassertions.mode=FULL_ASSERT -Dassertions.budgetMs=250 `
  -Dassertions.revision=$(git rev-parse HEAD) -Dassertions.output=artifacts/assertions/full-assert.jsonl

# Portal
cd web
npm ci
npm run prisma:generate
npm run lint
npm run typecheck
npm run test:unit
npm run test:nullability
npm run build
npm run test:ui          # Playwright; needs the isolated nullability_ui schema
cd ..

# Infra helpers (JAVA_HOME must point at a JDK with javac)
python -m unittest discover -s infra -p 'test_*.py'

# Host conformance kit
cd infra/host-conformance; npm ci; npm run typecheck; npm test
```

The integration smokes (`npm run test:*:integration` in `web/`, such as `test:api-booking`, `test:api-dispatch` and `test:api-repair`) need the routing fixture (`node infra/fixture-routing.mjs`, port 18001) and a scheduler on port 18000 pointed at an isolated `waterflex_test` database. Never run them against a real customer database. `npm run test:fake-data:routed` is the exception that needs real road routing for `metro-omaha`; CI does not run it.

### CI

`.github/workflows/ci.yml` runs on pull requests to `main` and pushes to `main`, skipping Markdown-only changes. A pull request runs the jobs that check what it changes, and the push that merges it runs the ones the pull request left out (`infra/ci_scope.py`). It reports two aggregate checks, **Build and unit** and **Booking and optimizer integration**, that pass only when every job they cover passes or was left out for that reason, and runs **Browser regressions** beside them. Booking and optimizer integration includes **VM stack over HTTPS**, which builds the scheduler's image and checks the sandbox stack through `scheduler-proxy` (`infra/check-vm-stack.sh`). The longest checks run in parts, side by side ([CI runtime and coverage](docs/ci-runtime.md)). `solver-assertions.yml` runs the Timefold assertion modes on pull requests that touch the scheduler and on the night after its code changed, and `maintenance.yml` builds the images and runs `npm audit` weekly.

## Deployment

The scheduler runs on its own VM in production. [deploy/vm/README.md](deploy/vm/README.md) has the VM's Compose file (the database, the booking and daily pools behind `scheduler-proxy`, one routing service per metro, and optional Nominatim and Prometheus), the install steps using `deploy/vm/.env.example`, and a local rehearsal that runs the VM stack beside this development stack. The scheduler creates and migrates its own schema (`java -jar scheduler-service.jar --command=migrate`).

## Documentation

Living references:

- [Operations runbook](docs/operations-runbook.md): running the scheduler, scaling levers, failure modes.
- [Scheduling policy](docs/scheduler-policy.md): promises, overtime, cost and fairness, lifecycle, configuration.
- [Stateless API design](docs/stateless-api-design.md) and [integration guide](docs/integration-guide.md), with the [OpenAPI contract](docs/api/openapi-v1.yaml).
- [Dealerships and depots](docs/dealerships.md), [address matching and booking location](docs/address-and-location.md) and [sequential booking tests](docs/sequential-booking-tests.md).
- [CI runtime and coverage](docs/ci-runtime.md) and [nullability remediation](docs/nullability-remediation.md).

Research records are kept locally in the gitignored `research/` folder and are not part of the repository: the API load results and solver experiments behind each default, the configurable experiments guide, the field validation and algorithm comparison reports, the Timefold audit and its remediation phases, the dated study reports with their evidence, the explainers and a local copy of the Timefold Solver documentation that code comments cite by section number. Study scripts in `infra/` write their evidence to `research/evidence/`.

## Known harmless log lines

These come from upstream images or tools and need no action: Nominatim's `ASGI app factory detected` warnings (one per worker) and its `Website setup is no longer required` notice, and a PostgreSQL `could not receive data from client: Connection reset by peer` logged when the `prisma migrate deploy` CLI in `schema-migrate` exits.

## Current limitations

- Manual reassignment is not exposed in the dispatch UI; optimization proposals and guarded apply are the supported route-change path.
- The `/technicians/time-off` technician selector and staff controls do not authenticate anyone.

## Contributing

[AGENTS.md](AGENTS.md) holds the repository's working rules: plan tracking, nullability as an acceptance criterion, how benchmarks and studies are run and promoted, and workspace hygiene.
