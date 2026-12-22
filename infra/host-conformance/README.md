# Scheduler host conformance kit

Proves, against a running scheduler and over its public API only, that the scheduler answers every call the way [`docs/api/openapi-v1.yaml`](../../docs/api/openapi-v1.yaml) says, and shows a host's engineers working examples of each call sequence: snapshots, booking (offers, select, release, confirm), daily and repair proposals, commits, idempotent replays, cancellation, and the refusals a host must handle. Run it before go-live and after every scheduler upgrade; [the integration guide](../../docs/integration-guide.md) explains each sequence it exercises. It needs nothing but the scheduler's URL and a token: no database access, no repository code, no portal.

## Requirements

- Node 22 or newer.
- A scheduler reachable at its API address, with a routing service for the metro you name.
- A token for a **dedicated tenant**, for example `conformance`. The kit creates and confirms bookings and commits proposals under its own technician IDs on dates two to five days ahead; each booking search replaces the tenant's booking state for its metro and date, so never run it with a tenant that serves real customers. Issue the token on the scheduler host and keep it in your secret store or your shell's environment, never in a file:

  ```sh
  export SCHEDULER_STUDY_TOKEN="$(java -jar scheduler-service.jar --command=issue-token conformance "Conformance kit" "go-live check" \
    | sed -n 's/^token: //p')"
  ```

  On the scheduler VM, run the same command through the `scheduler-admin` service (see `deploy/vm/README.md`). Revoke it with `--command=revoke-token <id>` when you are done.

## Running

```sh
cd infra/host-conformance
npm ci
npx tsx conformance.ts --url https://scheduler.internal.example --token-env SCHEDULER_STUDY_TOKEN \
  --metro metro-omaha --time-zone America/Chicago --area 41.22,-96.05,41.28,-95.95
```

The command's options:

- **`--url`:** The scheduler's base URL, without `/api/v1`.
- **`--token-env`:** The environment variable holding the dedicated tenant's token (`wfs_` and 43 characters). Or **`--token-file -`** to read it from standard input, piped from a secret store; `--token-file <file>` also works but leaves the token on disk. Give exactly one; the tools share this rule (`src/token.ts`).
- **`--metro`:** A metro the scheduler routes (one of its `ROUTING_METRO_URLS`).
- **`--time-zone`:** The metro's IANA time zone; dates and shifts are local to it.
- **`--area south,west,north,east`:** A box of streets inside the metro, at most one degree each way. The kit places its technicians, visits and jobs at fixed points spread over it, the same on every run. Keep it to an area where any two points are well under an hour's drive apart.
- **`--points fixture`:** Instead of `--area`: the fixed points of `infra/fixture-routing.mjs`, for a scheduler routed by that fixture (CI).
- **`--out`:** Report directory, default `./conformance-report`.
- **`--only`:** Comma-separated groups to run, for example `Booking,Daily`.

A run takes under a minute: six daily or repair proposals use the shortest daily search the contract allows (5 seconds). The exit status is 0 when every case passed, 1 when any failed and 2 for a usage error. `conformance-report.json` and `conformance-report.md` in the report directory list each case, what it proves, its time and, for a failure, the request that answered unexpectedly with the scheduler's reply.

## What it checks

The groups of cases the kit runs:

- **Integration:** 401 with a `Bearer` challenge and no body without a valid token; `whoami`; every answer names a contract version (`X-Scheduler-Version`) at least the kit's; an unknown path (404 `NOT_FOUND`); a wrong method (405 `INVALID_REQUEST` with `Allow`).
- **Strict parsing:** an unknown field, a duplicate key, money as a JSON number, an hourly rate above 500, a mileage rate with five decimal places, a missing `plannedStart`, missing `absences`, a `tenantId` in the body, an uppercase `requestId`: each a 400 `INVALID_REQUEST`; a body over 8 MiB (413).
- **Routes:** evaluate times the host's order, with no buffer fields unless asked; with `Rates.arrivalBuffer` each stop's `arrivalBufferStart` is its window end less the buffer and `stopsInsideBuffer` counts the stops past it; with `TechnicianDay.lunch` the route's `lunch` lasts its whole duration inside its window, clear of every stop, and a lunch over an absence is refused with a 400; geometry draws every leg and marks each stop `source: HOST`; insertions lists a day's gaps in order with added drive equal to the two new legs less the replaced one, half-hour starts inside their promised windows, and a moved appointment's own window kept at its old position; an unlocatable technician-day is skipped as `LOCATION_UNRESOLVED`.
- **Booking:** offers honour `offerLimit` and `windowHours`, start on the hour and hold about 10 minutes; a `requestId` replays its answer and refuses a different body; select, select again, a second offer of the set (409), release, release again, select after release (409), an unknown offer (404); a new search ends earlier offers; confirm against a fresh snapshot returns the job under its own ID inside the offered window, and replays the same receipt; a late search on records older than ones already used (409 `STALE` listing the newest timestamp, replayed, every hold kept); 22 horizon dates (400); a job ID equal to an appointment ID (400); a frozen date (422).
- **Daily:** an improvable day is proposed `IMPROVED`, replays, commits with the proposal's assignments, replays the commit, and refuses a second commit (409 `NOT_COMMITTABLE`); a commit missing a technician-day (400); a changed `lastModified` (409 `STALE` listing the change); an unknown proposal (404); a proposal sent with `Prefer: respond-async` is queued (202 with `Location`, `Retry-After`, `Preference-Applied`), polled to `COMPLETED` with 201 and the proposal, and its `requestId` then replays the same proposal synchronously; an unknown status (404); a frozen date (422); current routes that do not hold (422 `CURRENT_ROUTES_INFEASIBLE`, replayed, and `routes/evaluate` reports the day infeasible).
- **Repair:** a day-long absence moves the absent technician's visit to another technician.
- **Cancellation:** an unknown `requestId` (404) or a malformed one (400); a running daily proposal is cancelled (202), answers 409 `CANCELLED`, and its `requestId` runs again on retry; a queued proposal is cancelled (202), its status reports 409 `CANCELLED`, and queued again it runs.

Every response body is checked against the spec's schema exactly: an unknown or missing field fails the case. Problem `message` text is for people and never compared; cases check the `error` code, and that `retryable` is true exactly for `BUSY` and the three `*_UNAVAILABLE` codes. `test/spec.test.ts` keeps the kit's schemas equal to the spec, so the kit cannot drift from the contract it proves.

## Reading the snapshots as examples

`src/snapshot.ts` builds snapshots as a host should: every required field present, `absences: []` sent explicitly, money as decimal strings, `sequence` and `plannedStart` in the same order, one `lastModified` per technician-day, and the client's policy and rates on every call (the kit sends its own test values). `src/cases.ts` shows each call sequence with the checks a host's integration should make on the answers.

## Load tool

`load.ts` drives a scheduler with concurrent work over the same public API, for capacity planning and before and after performance changes. It uses the same kind of dedicated tenant and token, never a client's.

```sh
npx tsx load.ts --url http://127.0.0.1:8000 --token-env SCHEDULER_STUDY_TOKEN --metro metro-omaha   --time-zone America/Chicago --area 41.22,-96.05,41.28,-95.95 --scenario booking --concurrency 5 --duration-s 60   --metrics-url http://127.0.0.1:9000/actuator/prometheus --docker <routing container>
```

- **booking:** each of `--concurrency` desks books like a host: a search over `--horizon-days` dates (from two days ahead) for a new 60-minute job, then either releases the offers or (`--confirm-rate`, default 0.3) selects the first, confirms it against fresh records and writes the receipt with a compare-and-set. The records live in an in-memory host (`src/load/host.ts`): `--technicians` per date with `--appointments` visits each, every write stamping a new `lastModified`, so concurrent desks see each other's bookings as a real host would.
- **daily:** `--concurrency` planners ask for proposals of one day of `--daily-technicians` technicians, again and again, with `--cost-seconds` and `--fairness-seconds` of search.
- **mixed:** booking desks and `--daily-concurrency` planners at once.
- `--daily-mode async` queues each daily proposal with `Prefer: respond-async` and polls its status as `Retry-After` asks; "daily queue" is the call that queues it and "daily proposal" the time to its completed answer, and the report adds how long queued proposals waited before their calculation started. `sync` (default) calculates within the call. To see fairness between clients, run two load tools at once with tokens of two tenants.
- `--jobs cold` (default) places every job at a new point, so its routes are fetched; `--jobs warm` cycles eight points, so they come from the route cache. The difference between the two is the cold-routing cost.
- A 429 is repeated with the same `requestId` after `Retry-After`, and the wait counts in the call's time, as a host would see it. A search or confirm answered 409 `STALE` is sent again from current records with a new `requestId`, and counted. `--seed` fixes the run's points and choices; runs with different seeds share no point.
- `--date-spread` gives each booking desk its own run of `--horizon-days` dates after the previous desk's, so desks book different technician-days. Without it every desk searches the same dates, and the 409 `STALE` resends that follow measure the desks' conflicts as much as the scheduler.
- `--horizon dynamic` chooses each search's dates from the booking metro's current records, as the portal's dynamic booking horizon does (`web/lib/bookingHorizonCore.ts`; the kit's copy is `src/load/horizon.ts`): through `--lead-weekdays` (default 2) weekdays past the furthest weekday whose route spans fill `--full-percent` (default 85) of the technicians' open minutes, at most `--horizon-weekdays` (default 15). Confirmed bookings lengthen the spans, so the horizon can grow during a run. `--horizon-weekdays` alone with the default `--horizon fixed` searches that many weekdays every time. `--booked-weekdays N` gives the first N weekdays `--booked-appointments` (default 4) visits per technician-day, each held to the hour it starts, which with the kit's 08:00 to 17:00 shift spans 86 percent, so those days start booked out and stay so as bookings land. They may run past a fixed horizon, as a booked-out dealership's do. The report's Horizon table splits searches by their number of dates, with refinement outcomes, `searchComplete: false`, `incompleteDates` and latency for each. `infra/run-horizon-study.ps1` runs the fixed and dynamic study matrix.

- `--window-threshold` sets the policy's `regularWindowThreshold` (default 2). A search whose first pass finds no more distinct regular windows than the threshold must run the refinement, which is then never shed and never capped; 1000 makes every refinement required. `--refinement-ms` sets the policy's `bookingRefinementMs`, the cap on an optional refinement (0 to 3000); without it the scheduler's configured cap applies (2000 unless changed). The report counts SHORTENED refinements by what stopped them (`CAP` or `DEADLINE`) and the first pass's distinct regular window counts (`regularWindowsFound`), the number the threshold is compared with.
- `--scheduler-log <container,...>` (both tools) reads the named scheduler containers' request log for the run with `docker logs` and reports the scheduler's own attribution of this tenant's calls per operation and status: slot wait, routing, engine, database, the commit phase, routing pairs and fetched legs, and CPU (`serverBreakdown` in the JSON, the shape of the October 14 performance evidence). `quality.ts` attributes per variant by the searches' request IDs. The plain console format and the VM's ECS JSON are both read. The tenant comes from `/api/v1/whoami`. With several containers named (a replica pool behind the proxy), `serverLog` lists each container's share of this tenant's request lines, which shows which replicas served the run.

`quality.ts` compares the offers themselves across window thresholds and refinement caps, on the same records. It builds one booking metro (the same options as above), optimizes every date with daily proposals as the overnight run would, then for each of `--cases` job addresses searches once per `--variants` value in a rotated order. A variant is a threshold, optionally with a refinement cap: `2:500` is threshold 2 with `bookingRefinementMs` 500, `1000` is threshold 1000 with the scheduler's cap (default `2,1000`, the first the baseline; `--thresholds` lists variants without caps). The best offer of each search is confirmed and priced: its receipt is applied to a copy of the day and both are timed with `/api/v1/routes/evaluate`, so the report gives what the booking adds to the modeled fleet cost and how many existing visits it moved. Nothing is written to the host; the confirmed days are stamped as written and cancelled, so the next search is not refused as STALE. The report (`quality-report/`) lists, per variant, offers, days to the first offer, days offered, the best offer's added cost, visits moved and search latency, then each variant against the baseline case by case. `infra/run-threshold-study.ps1` runs both tools over the window threshold matrix, and `infra/run-refinement-study.ps1` over the refinement cap and search capacity matrix (its capacity part runs one tenant per simulated client, each with one desk, against a scheduler it restarts with 2 and then 5 search slots).

The report (`load-report/` by default, JSON and markdown) gives each operation's caller-side p50, p95, p99 and maximum, its statuses and error codes, the booking outcomes (searches per minute, `searchComplete` rate, offers per search, holds lost, host write conflicts) and daily decisions. With `--metrics-url` (the scheduler's private management port) it adds the scheduler's own view: server time per route and status, admission rejections, routing pairs fetched, and the scheduler process's CPU and heap through the run. `--docker` adds CPU and memory of the named containers. The tool exits 1 when a response breaks the contract or a receipt drops an appointment, so a load run also checks correctness. `research/api-load.md` (kept locally, not committed) is the measurement protocol and its results.

`--points-file <JSON>` (both load tools) takes points from a list of known-routable locations (`{"points": [{"lat": ..., "lng": ...}]}`), such as real job addresses, instead of spreading them over `--area`. Over a wide area random points can land out of a road's reach, which the scheduler answers with 422 `CURRENT_ROUTES_INFEASIBLE`. The list is walked in a seeded order, and after each full pass every point moves by under about 90 metres, so a cold run never repeats a point. `infra/vm-perf/build_points.py` builds one from imported backtest days.

## Drive-time load tool

`routes-load.ts` drives the calls a dispatch screen makes around a drag and drop: `POST /api/v1/routes/geometry` and `POST /api/v1/routes/insertions`. Nothing is stored by these calls.

```sh
npx tsx routes-load.ts --url http://127.0.0.1:8000 --token-env SCHEDULER_STUDY_TOKEN --metro metro-paso-robles --time-zone America/Los_Angeles --request-file day.json --mode session --callers 5 --pace-ms 10000 --duration-s 300
```

- **Modes:** `geometry` and `insertions` send one call per move. `session` is the integration guide's sequence: open the day (geometry), pick a job (insertions with timed stops), drop it at the first start offered (geometry of the day holding the job). A pick that offers no start is counted as "session, nowhere to drop", so "session" is always a whole drag.
- **Days:** `--request-file` sends a recorded geometry request; `--technicians` with `--points-file` or `--area` generates days of `--appointments` visits each.
- **Jobs:** `--placement fresh-job` (default) keeps the day and moves the job, `fresh-day` sends a new day and job every call (nothing cached), `repeat` sends the same day and job (every leg cached).
- **Pacing:** without `--pace-ms` each dispatcher moves again as soon as answered. With it, each moves on a fixed clock whatever the answers, so a slow scheduler shows as queueing and lateness rather than as fewer calls; a dispatcher with `--max-outstanding` moves open skips a tick and counts it.
- **Outcomes:** calls are never retried, so 429 and 503 are counted with their `Retry-After`. Every answer is checked against the contract.

The report (`routes-report/`) keeps every call with its send time, total time, time to headers and answer size, and per operation the percentiles, calls answered 200 per second and pacing lateness. `infra/vm-perf/` runs it, with `load.ts`, against the scheduler VM.

## Development

```sh
npm run typecheck
npm test
```

CI runs both in "Portal checks", and runs the kit and a 15 second mixed load against the CI scheduler and fixture router in "Database and core workflows (contracts)".
