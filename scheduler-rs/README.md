# Rust scheduler

The engine that will plan technician days in place of Timefold, and the service that will replace the Java scheduler. The service answers every call of the contract over HTTP. The pools of the VM and of the local stack run it when `SCHEDULER_BOOKING_ENGINE` or `SCHEDULER_DAILY_ENGINE` is `rs` ([the runbook](../docs/operations-runbook.md#the-rust-scheduler)), and no deployment has them set yet. The policy it implements is in [docs/scheduler-policy.md](../docs/scheduler-policy.md), "Planned policy for the Rust scheduler".

## Layout

- **`crates/engine/`:** The library, with no I/O:
  - `daily.rs`: what a service calls to improve or repair a day.
  - `evaluate.rs`: the timing of a route as it is, or with every visit at the start it has, and why it does not hold.
  - `day.rs`: the versioned JSON form of a day and its validation.
  - `problem.rs`: a day as the search reads it, with working intervals and leg tables.
  - `cost.rs`: the exact cost and the one weighted number that ranks plans.
  - `timing.rs`: the cheapest timing of one technician's route.
  - `segment.rs`: a constant-time lower bound that rejects most moves that cannot hold.
  - `search.rs`, `plan.rs`: the daily search and the routes it changes.
  - `pricing.rs`: every route of one technician that is worth more than it costs.
  - `generate.rs`: the lower bound, and the best plan that can be made of all routes seen.
  - `fairness.rs`: the fairest plan that costs little more than the cheapest one.
  - `booking.rs`: the windows a new job can have, and the offers that can be held side by side.
  - `replan.rs`: the day after a change, for a repair or a day in progress.
  - `diagnosis.rs`: what a route that does not hold breaks, in numbers.
  - `interrupt.rs`: stops the integer solver when a search is cancelled. This is the only unsafe code.
  - `checker.rs`: an independent check of a finished plan. The check reads the day as given and calls nothing from the timing or the derived tables.
- **`crates/service/`:** The public API on the engine, as a library and as the program `scheduler`:
  - `json.rs`: the strict reader of requests and stored documents, and the one form in which they are written.
  - `decimal.rs`, `time.rs`: exact decimals, dates, instants and time zones.
  - `facts.rs`, `request.rs`, `answer.rs`: the records of the contract, each with its checks.
  - `draft.rs`: from a request to the engine's day, and from a plan to the answer.
  - `calculate.rs`: the engine's run for a request, with the decision and its reason in words.
  - `main.rs`, `settings.rs`, `scheduler.rs`: the program, what it is started with, and its connections.
  - `api.rs`, `health.rs`, `log.rs`: the calls with their tokens and headers, `/health`, and the log.
  - `proposals.rs`, `admission.rs`: a request from its body to its answer, and how many are worked out at once.
  - `commit.rs`: the visits of a proposal that a host has to write.
  - `booking.rs`, `booking/`: a booking from the request for arrival windows to the appointment, and what is kept of each date: the held slots, and how they go on when the host changes its routes.
  - `evaluate.rs`, `geometry.rs`, `insert.rs`: whether the routes of a host hold and what they cost, their lines on the map, and every place that another job could have in them.
  - `refused.rs`: what a host is told when it does not get what it asked for.
  - `store.rs`: the tables shared with the Java scheduler.
  - `roads.rs`, `places.rs`, `street.rs`, `http.rs`: roads from the routing service, and addresses from Nominatim.
- **`crates/cli/`:** `scheduler-cli`, which runs the engine on day files.
- **`fixtures/`:** What the Java scheduler says: `route-timings.jsonl` has routes with their timing, `proposals.jsonl` has requests for proposals with their answers, `routes.jsonl` has the same for the calls about routes, `bookings.jsonl` has dates with the windows and the offers found for a new job, `booking-days.jsonl` has requests for offers with what was stored of their dates and what becomes of it, and `addresses.jsonl` has addresses with what Nominatim is asked about them and the house that is chosen. `EngineFixtureTest`, `ProposalFixtureTest`, `RouteFixtureTest`, `BookingFixtureTest`, `BookingDayFixtureTest` and `AddressFixtureTest` in `scheduler-service` keep them equal to what Java says.
- **`yardstick/`:** 50 made-up days from the algorithm review of 2026-12-24, with the best known plan of each and a proven lower bound on its cost (`best.json`). The bounds come from other code, so they check the ones worked out here. That code proved 43 of the plans best; the engine has since found better plans for six of the others.

## The day format

Version 1 is defined by `crates/engine/src/day.rs`. Times are whole seconds after an origin the writer chooses, legs are `[minutes, meters]` with the travel buffer included, and rates are in units of 0.0001 dollars. A field that may be null must still be written: a day that leaves out a technician's `lunch` is refused, not read as a day without lunch.

These fields are reserved and refused by name until the engine supports them:

- `capacity` of a technician and `load` of a visit, for parts
- `prize` of a visit, for optional jobs
- `startsWith` of a visit, for jobs that need two technicians

## Building

The engine solves linear and integer programs with [HiGHS](https://highs.dev), which is C++ and is compiled from the sources its crate carries and linked in statically. A build needs CMake, a C++ compiler and `libclang`. macOS has the last two in the Xcode command line tools. No Windows build has been tried yet.

`pgo.sh` builds with a profile of the engine at work. It builds the engine with counters in it, lets it plan the yardstick days, and builds it again, so that the compiler favors what a search really does:

```sh
RUSTFLAGS="-C target-cpu=native" ./pgo.sh -p scheduler-cli
```

- **Arguments** go to the last build, and `RUSTFLAGS` to both. Leave `target-cpu` out for a build that runs on every processor of its kind.
- **Tool:** the script needs the compiler's own `llvm-profdata`, from `rustup component add llvm-tools`. `LLVM_PROFDATA` names another one.
- **Training:** `scheduler-cli train` books the visits of each day again, plans the day, makes it fair and plans the rest of it again three hours in, then does the same with time off, overtime, paid limits and other lunches added. The solver is C++ and gets no profile.
- **Gain:** on an Apple M5 Pro the same search takes 11% less time on plain days and 14% less on days with more rules, measured on days the profile was not trained on. Naming the processor made no difference there. On a server's processor, an AMD EPYC 9V74 in GitHub's runner, it is 12% and 15%, and 14% and 16% with `x86-64-v3` named; `native` is no faster than that. The solver gets nothing out of it, so a search of 10 technicians that runs until its plan is proven takes 3% less time.

### The image

`Dockerfile` makes the image of the server. It is built from the root of the repository, like those of the Java services:

```sh
docker build -f scheduler-rs/Dockerfile .
```

- **Program:** `pgo.sh` builds it in a first stage, and only the program goes into the image. It runs as uid 10001.
- **Processor:** on x86-64 the program is made for `x86-64-v3`, which has AVX2 and which servers have had since about 2015. An older processor refuses to start it (`CPU ISA level is lower than required`). `--build-arg CPU=x86-64-v2` makes one for those. On arm64 it runs on every processor.
- **Crates:** the program carries the names and versions of its crates (`cargo auditable`), so that the weekly image scan can look them up.
- **Time:** from nothing the build takes 5 minutes in GitHub's runner with 4 processors. After a change to the Rust sources it takes 2 on the same machine, because the solver comes out of a compiler cache. Another commit with the same sources takes the finished program out of the last published image, in seconds.
- **Size:** 136 MB on x86-64, of which 35 MB have to be downloaded.

## The search

`search` starts from the day's own routes. In each iteration it takes a few runs of neighboring visits out of the plan and puts each visit back where it adds least, then keeps the new plan or undoes it. It accepts a worse plan often at first and rarely at the end. This is the ruin and recreate of Christiaens and Vanden Berghe, "Slack Induction by String Removals for Vehicle Routing Problems" (Transportation Science, 2020).

- **Every rule holds at every step.** A visit that fits nowhere is left out, at a price above every other, and is tried again in each iteration.
- **A visit left out** may only fit after others have moved, by way of plans that cost more. The search counts how often each visit was left out, and goes on from a plan that leaves out easier ones, whatever it costs. The idea is the paper's fleet minimization.
- **Few routes are timed.** A route answers where a visit fits best once, and the answer is kept under a hash of the route. A new question bounds every place in constant time and times only the places that can still win.
- **Threads** search on their own and exchange plans after a fixed number of iterations. With an iteration limit and no time limit, the same day, seed and thread count give the same plan.
- **`unimproved`** in `Limits` ends a search that has found nothing better for that long. The search then cools down within that time, and does so again from the best plan as long as it helps.

## The lower bound

Half of the time (`proof` in `Tuning`) goes to route generation, first after a short search and again at the end. Days with up to 50 visits have one more go, after a moment of searching, and that settles most of them. Each goes on with the routes of the one before. Route generation answers how far a plan can be from the best one:

1. A linear program picks the cheapest mix of the routes seen so far that covers every visit. Its prices say what each visit is worth.
2. Pricing looks for routes that are worth more than they cost, one technician per thread, and adds them. When there are none left, the program's value is a lower bound on the cost of every plan.
3. An integer program picks the best plan from every route cheap enough to be in a better one. When it finishes, the plan is proven best and the search ends early.

When the best plan leaves out visits, route generation is asked something else first: is there a plan that leaves out fewer? That question goes to a copy of the day in which nothing costs anything, so any plan that keeps the rules will do. The search goes on from a plan found this way. A no settles how many visits have to stay out, which is `Found.fewest`.

`Found.bound` is that bound in cents, or `None` when it was not worked out in the time:

- **What it covers:** plans that leave out no more visits and use no more buffer and overtime than the plan returned. A plan that uses none of these and costs no more than its bound is the best there is.
- **How it is computed:** in whole numbers from the program's prices, which are rounded first. Any prices give a bound that holds, so the solver's rounding can make it looser but not wrong. Only the last step, the integer program, relies on the solver's own tolerance, and a thousandth of a cent is given away for it.
- **Where it is loose:** a late arrival within the buffer is not charged for, so the bound is lower than it could be when a plan uses the buffer.
- **Where there is none:** on a day with a time that is not on a whole minute, and where one technician could do more than 128 visits.

## The fairness phase

`fair` takes the cost search's result and a cost ceiling, and looks for the plan whose busiest technician is least busy. How busy a technician is, is their paid minutes over their regular capacity. The plan serves every visit, has no overtime and uses no more buffer than the one it starts from. As in the Java scheduler, the phase is skipped when the cost search left visits out or had to use overtime.

That nobody is busier than some share is the same as a lower paid limit for each technician. So each step asks the search a question: with these limits, is there a plan within the ceiling? A plan answers yes, and a lower bound above the ceiling answers no.

1. The first questions halve the range between what is impossible and what the plan has. After a proof that did not finish, the next questions search longer and keep little time for theirs, or none on a day with more than 50 visits.
2. The last question asks for a plan that is fairer by any amount at all. A no proves that the plan is as fair as can be.
3. The rest of the time looks for the cheapest plan that is as fair.

`Fair.least` is the least busy that the busiest technician can be, as far as the answers show. It equals `Fair.busiest` when the plan is proven fairest.

- **One pool of routes:** the questions start from the routes that the cost search and the earlier questions found worth having.
- **One timing for a route:** under a lower limit a route may leave later, which costs less but uses more buffer. The policy times a route the same way whoever else is busy, so every plan is judged again with its own timing before it counts.

## The booking search

`booking::search` finds arrival windows for a new job on every date of a horizon, and `booking::offer` chooses the ones to offer. Nothing here is random: the same dates give the same offers.

A date is searched as a sequence of arrangements of its visits. The first is the day as it stands. The others move, swap and turn around visits of a few promising technicians, and go on from the cheapest arrangements that hold. The job is tried in every place of each, and in every window.

- **What counts:** a place where the whole day still holds, with the slots held for other customers and without them, and where the day uses no more late-arrival buffer than before.
- **What wins:** the place that adds the fewest whole cents. Between equal ones, the busiest technician whose day changes should be as little busy as can be.
- **One sequence for all windows:** what an arrangement costs without the job does not depend on the window. A route is timed once with the job in every place and window, however many arrangements contain it.
- **Dates take turns,** one arrangement at a time, so a search that is told to stop has looked at each of them. The day as it stands comes first, and `Reach::standing` looks at nothing else. That is the first pass, which needs few roads.
- **Offers** are held together until the customer takes one. So those on one date share an arrangement of the other visits, and the day is timed and checked with every one of them in place.

`Reach` says how far a search looks. Its defaults are the limits of the Java scheduler: the visits of 6 technicians may move, 2 moves may follow each other, the search goes on from the 8 cheapest arrangements after the first move, and it weighs 500 arrangements for a date. The last limit is the tight one. With six technicians who have four visits each there are more than a thousand moves to choose from, so on such a day no second move is tried.

## The daily decision

`daily.rs` decides about a day as the Java scheduler does, with the fairness of the new policy:

- **`current`** writes out the day's own plan. When a route does not hold, it says what every route breaks, in the numbers the Java scheduler gives: jobs the technician may not do, legs without a road, seconds late, seconds outside the shift, minutes over the limits and seconds that the lunch ends too late.
- **`improve`** runs the cost search and then the fairness phase, which also gets the time that the cost search left. The new plan is taken when it has no overtime and improves on the day's own plan in this order: less overtime, less late-arrival buffer, a less busy busiest technician, less cost. A cheaper plan that is less fair is refused as long as the day's own plan costs no more than the fairness budget allows.
- **`repair`** gives a technician more time off and plans the day again, in one search with the time of both phases. The plan is taken when it serves every visit without overtime. Once it is certain that a visit has no place, the search ends.

An answer has the plan, the reason and the lower bound on the plan's cost. No plan leaves `daily.rs` without passing the checker.

## Repairs and days in progress

A day that changes after it was planned needs no mode of its own. `replan.rs` writes the change into the day, and the same search starts from the routes in it:

- **`with_absence`** gives a technician more time off, for a repair. A lunch whose window the time off overlaps is dropped, as the policy has it.
- **`in_progress`** takes the plan followed so far and the time now, and fixes what has happened. A visit that has begun keeps its minute, a technician who is driving finishes the drive, and a lunch that has begun keeps its time. Nobody at the start point leaves before now.

A technician who goes home during the day needs both: the day as it stands, and time off from the moment they are back.

- **Cost, bound and proof** are those of the whole day, with what has already happened in them. Only the late-arrival buffer counts from now on.
- **Capacity:** the changed day no longer shows how long the whole day was, so `regularMinutes` keeps the minutes that fairness counts.
- **Limit:** the day must have gone to plan until now. A plan that breaks a rule, such as an arrival after the window, is refused, and so is one where a technician left or came back at another time than the engine would plan.

## Requests and answers

The service reads and writes what the Java scheduler does, byte for byte. While both run they share one database: a request sent again is recognized by the digest of its canonical JSON, a queued request can be run by either, and a stored answer is sent again by the one that is asked.

- **Reading is strict.** An unknown field, a field given twice, a number for a text and a decimal with extra zeros are refused, with the place in the document. The contract is the measure: the Java scheduler lets a few values of the wrong type through, which [the policy](../docs/scheduler-policy.md) lists.
- **Fractions of a second** cannot be planned with. A shift, a lunch or a window is tightened to the whole seconds in it, and time off is widened to those around it. The answer's `arrivalBufferStart` still comes from the window as it was sent.
- **Roads** are looked up between points with five decimal places, rounded as the Java scheduler rounds them, so that both use the same rows of the road cache.
- **What Java cannot answer:** a proposal request without technician-days, or with a technician and an appointment of the same ID, makes the Java scheduler fail with a 500. Here the first has nothing to optimize and the second is a day like any other.

## Routes as they are

Three calls answer questions about routes that a host already has. Nothing is planned and nothing is kept:

- **`POST /api/v1/routes/evaluate`:** Times each route in the order it has. With `keepPlannedStarts` every visit keeps its start and only the lunch is placed. That needs no second timing: the visit's window is narrowed to the second of its start, and the late-arrival buffer is still counted in the real window.
- **`POST /api/v1/routes/geometry`:** Draws the routes on the map. The points of a long route go to the routing service in parts of 65, each of which begins where the one before it ends.
- **`POST /api/v1/routes/insertions`:** Tries a job in every gap of every route, at every start on the client's clock. A start is offered when the whole day holds with it and uses no more of the late-arrival buffer than before. An evaluation of the day with that start gives the same cost.

Each answer is a function of the request, the places and the roads alone, so the tests compare it with Java's without a network. The two differ in these places:

- **Days that do not hold:** Their cost is only a hint. Here it is that of driving the routes anyway, and in Java that of the part before the first visit that a route cannot reach.
- **Waiting:** No call waits for a calculation to end, because each is done within milliseconds. In Java an evaluation or a drawing gets a 429 when there is no slot. Insertions have a limit of their own in both.
- **Places that no road reaches:** A drawing with one is a 422 that names the technician. Java answers with a 503, as if it could go better the next time.
- **Order of drawn routes:** They come in the order of the technicians' IDs. In Java they come in that of the request.

## Commits

`POST /api/v1/daily/proposals/{proposalId}/commit` gives the host every visit of a proposal to write, if nothing that the proposal was worked out from has changed since. It takes proposals of either scheduler. A commit is one transaction, from the claim of the request's ID to the receipt:

- **Two commits at once:** One gets the receipt and the other a 409, because the first locks the proposal's row.
- **The same commit sent twice at once:** Both calls get the same receipt, because the second waits for the first. Java gives the second a 429.
- **A scheduler that ends in between:** Nothing has happened then, and the request can be sent again at once.

## Bookings

A customer who needs a visit chooses between up to four arrival windows. Each of them is a slot that is held for 10 minutes: the scheduler plans with it, though the host does not know of it. Four calls lead from the job to the appointment:

- **`POST /api/v1/booking/offers`:** Finds windows on the dates of a horizon and holds a slot in each. The slots of the job's last search end with it.
- **`POST /api/v1/booking/offers/{offerId}/select`:** Keeps the slot that the customer chose and gives the others back.
- **`POST /api/v1/booking/offers/{offerId}/release`:** Gives all of them back.
- **`POST /api/v1/booking/holds/{holdId}/confirm`:** Makes the slot an appointment. The receipt has every visit that the host has to write, those that were moved to make room among them.

For each date in a metro, a row has the routes that the scheduler plans with, the held slots, and the appointments that the host is known to have. Nobody watches the host. Each call that reads a date brings the row together with the host's snapshot, so a slot can be lost by the search of another customer, which finds that the host has changed a route that the slot depends on.

A search goes through these steps:

1. It waits for its turn. A replica works on 8 bookings at once, of which one client can have 6. A search that gets no turn in time ends with a 429.
2. It reads its dates with their versions, the addresses and the roads.
3. The first pass tries the job in the days as they stand. The engine needs a few milliseconds for that, so it is never cut short. When the roads come too late for the deadline, the search ends with a 503.
4. The second pass moves other visits as well, until a second before the deadline. When the first pass has found more windows than the client's `regularWindowThreshold`, the search could do without it. Then it has `bookingRefinementMs`, or else 2 seconds, and is left out while another booking waits for its turn.
5. The offers are stored if no other booking has written the dates of their slots since step 2. Otherwise the search goes back there while it has time. When that has happened 20 times it ends with a 429.

So nobody waits for a search to think. A date is only locked to be written, and several dates in one order that the Java scheduler shares. Two searches for one job are stored one after the other, so that only the slots of the last one are held.

An answer that the same request would get every time is kept, a 409 too. The two schedulers work on the same rows and differ in these places:

- **Days that do not hold:** A technician-day whose own appointments do not hold is left out of the search and named in the answer. Java fails with a 500. A slot of somebody else on that date can still be confirmed.
- **Receipts that the host could not write:** Releasing the offer ends the wait for them. In Java a date can answer every booking with a 409 `STALE` until 10 minutes after the confirm, although the host has nothing newer.
- **Shifts that start within an hour:** The windows start on the hour, as the contract says. In Java they start at the minute of the shift.
- **Time:** Java gives up when the first pass is not done a second before the deadline. Here it may go on until the deadline itself. A confirm takes no turn, because it is done within milliseconds.
- **Dates that others change meanwhile:** A search or a confirm begins up to 20 times. Java gives up after three with a 429. The searches here are so fast and even that those of several customers begin again at the same moment, and only one of them wins each round.
- **Versions:** A `lastModified` before 1970 or after 2262 is a 400. Java cannot store it and fails with a 500.

## The server

`scheduler` answers these calls, and every other path of the contract with a 404:

- `POST /api/v1/daily/proposals` and `POST /api/v1/repairs/proposals`
- `POST /api/v1/daily/proposals/{proposalId}/commit`
- `POST /api/v1/booking/offers`, with `/{offerId}/select` and `/{offerId}/release`, and `POST /api/v1/booking/holds/{holdId}/confirm`
- `POST /api/v1/routes/evaluate`, `POST /api/v1/routes/geometry` and `POST /api/v1/routes/insertions`
- `GET` and `DELETE /api/v1/requests/{requestId}`
- `GET /api/v1/whoami`
- `GET /health` and `GET /health/live`

The proxies send the proposals and the requests to the daily pool and every other call to the booking pool. A replica of either answers all of them, so a call that ends up in the other pool gets the same answer. Only the queue is left to the daily pool.

The program works beside a Java scheduler on the same database and needs its migrations: `/health` names a migration that is missing or was changed. The Java scheduler also issues the tokens.

A request for a proposal goes through these steps:

1. The client is the one whose token it is. Without a token every path answers 401, so that it tells nobody what exists.
2. The request's ID is claimed. A request that was answered before gets the same answer, and one that is being worked on gets a 429.
3. When the calculations ahead would take more than 5 seconds, the request is refused with a 429 before anything is routed. `Retry-After` says how long they are expected to take. A calculation counts with its longest time, because nobody knows whether it will end early. One that was cancelled counts as done.
4. Addresses without coordinates are looked up, and roads that the store does not have are fetched, all within 30 seconds.
5. The engine works in a thread of its own once there is a slot, for the search time that the policy allows and at most 5 seconds more.
6. The proposal is stored together with the answer.

Only a 201 and a 422 are kept. Any other answer gives the ID back, so that the same request can go better the next time. A request goes on when the host hangs up, and the host finds the answer when it asks again.

A call can have a body of 8 MiB, and a larger one gets a 413. What a refused call has left of its body is still read, up to 16 MiB. Otherwise the connection would break off, and nginx would tell the host that no replica had answered.

### Requests in the queue

With `Prefer: respond-async` the host gets a 202 at once and asks `GET /api/v1/requests/{requestId}` for the answer. Such a request waits in the database until a worker of any replica takes it, whether Java or Rust:

- A worker takes a request only when there is a slot for it. Clients take turns.
- A client can have 50 requests in the queue. One more gets a 429.
- A request that has waited for 15 minutes ends with a 429.
- A request is started 3 times at most. It starts again when its replica is gone, once its lease is over, and when the store has failed, after 30 seconds. After that it ends with a 503.

`DELETE /api/v1/requests/{requestId}` cancels a request, in the queue or on a call, whichever replica works on it. One that waits ends at once. One that runs ends within a second, because the replica looks into the database twice a second, and once more in the transaction that would keep the answer. The host gets a 409 for it, and nothing is kept.

### Stopping

When the program is told to stop, it goes through these stages:

1. The workers take nothing more from the queue. What they work on has 25 seconds to end, and calls are still answered.
2. Requests from the queue that are not done go back into it. That does not count as a start.
3. New calls are refused, and those in progress have 30 seconds to end.
4. The rest is given up. The host gets a 503 and can send the request again.

### Watching it

`GET /actuator/prometheus` on the management port has the metrics, under the names of the Java scheduler. `GET /actuator/health` there says `UP` or `DOWN`.

The log has a line for every call and for every request that a worker has dealt with. When something was worked out, the line says where the time went. The time of the store is also in that of the routing, which reads the known roads and keeps the new ones. A search for offers has a `commitMs` as well, for checking and storing what it has found, which `SCHEDULER_BOOKING_PUBLISH_RESERVE_MS` has to be enough for:

```text
2026-12-25T06:27:03.070Z  INFO [tenant=omaha request=d78ef4ee-f648-48a5-90f8-b2ff462d5416] api operation="POST /api/v1/daily/proposals" status=201 elapsedMs=46 queueMs=0 routingMs=10 calculationMs=26 dbMs=19 dbCalls=5 routingPairs=54 cacheHits=0 fetched=54
```

Every night at 03:45 in Chicago the scheduler deletes requests and answers that are older than `SCHEDULER_RETENTION_DAYS`, roads that are older than 30 days, and the oldest roads beyond 500,000.

### Settings

The settings have the names that the Java scheduler gives them, so one deployment file serves both:

- **`SCHEDULER_RETENTION_DAYS`:** how many days requests and answers are kept. It is the only one that has to be set.
- **`SERVER_PORT`, `MANAGEMENT_PORT`:** 8000 for calls and 9000 for the metrics.
- **`JDBC_DATABASE_URL`, `DATABASE_USER`, `DATABASE_PASSWORD`:** the database. A URL with parameters is refused, because they would have no effect.
- **`SCHEDULER_DB_POOL_SIZE`:** 10 connections.
- **`ROUTING_METRO_URLS`, `ROUTING_AUTH_TOKEN`:** the routing service of each metro. Only `http` addresses are taken.
- **`GEOCODING_MODE`, `NOMINATIM_URL`:** `NOMINATIM` looks addresses up. Without it, a place needs coordinates.
- **`SCHEDULER_SEARCH_BACKGROUND_LIMIT`:** 1 calculation at once.
- **`SCHEDULER_INSERTIONS_CONCURRENT_LIMIT`:** 4 calls at once that look for a job's places, beside the calculations.
- **`SCHEDULER_BOOKING_CONCURRENT_LIMIT`:** 8 bookings at once, which the Java scheduler does not have. They wait for roads and for the database most of the time.
- **`SCHEDULER_BOOKING_REFINEMENT_MS`:** 2000 milliseconds for the second pass of a booking that could do without it, unless the client says otherwise.
- **`SCHEDULER_BOOKING_PUBLISH_RESERVE_MS`:** 1000 milliseconds that a search for offers keeps for storing them.
- **`SCHEDULER_SEARCH_THREADS`:** the threads of one calculation, which the Java scheduler does not have. By default the calculations share the processors.
- **`SCHEDULER_DAILY_QUEUE_WORKERS`:** 1 worker. With 0 the queue is left to other replicas.
- **`SCHEDULER_DAILY_QUEUE_POLL_MS`:** 500 milliseconds between looks into the queue. A request that comes through this replica is taken at once.
- **`SCHEDULER_DAILY_QUEUE_MAX_WAIT_MINUTES`, `SCHEDULER_DAILY_QUEUE_TENANT_LIMIT`:** 15 minutes and 50 requests.
- **`SCHEDULER_DAILY_QUEUE_DRAIN_MS`, `SCHEDULER_SHUTDOWN_GRACE`:** 25000 milliseconds for requests from the queue when the program is told to stop, and then 30s for calls.
- **`LOGGING_STRUCTURED_FORMAT_CONSOLE`:** `ecs` writes the log in JSON, with the names of the Elastic Common Schema.
- **`SCHEDULER_ROLE`:** `all`. With `booking` the queue is left to other replicas. `daily` only says which pool a replica belongs to.
- **`SCHEDULER_RELEASE`, `SCHEDULER_REVISION`:** what `/health` says it is.

## Measuring

Measure the search on the yardstick days with 1 second, 1 thread, 2 seeds and 6 days at once:

```sh
cargo run --release -p scheduler-cli -- yardstick yardstick 1 1 2 6
```

Each line has the plan's cost, its own bound (`bound`), the best known cost (`best`) and the bound other code proved (`proven`). The command fails when a plan breaks a rule, when it costs less than a proven bound, or when its own bound is above a known plan.

The table shows the search with and without route generation on the yardstick days, with 2 threads on an Apple M5 Pro on 2026-12-24. The gap is the average distance to the best plan known, and a proven run ended with a bound equal to its cost.

| Technicians | Time (s) | Gap without (%) | Gap with (%) | Runs with a bound | Runs proven |
|:------------|---------:|----------------:|-------------:|------------------:|------------:|
| 2 to 5      |        1 |           0.000 |        0.000 |        120 of 120 |  120 of 120 |
| 10          |        1 |           0.042 |        0.000 |          40 of 40 |    28 of 40 |
| 20          |        1 |           0.077 |        0.080 |          37 of 40 |     0 of 40 |
| 10          |       10 |           0.008 |        0.000 |          20 of 20 |    20 of 20 |
| 20          |       10 |           0.031 |        0.005 |          80 of 80 |    54 of 80 |

Measure the fairness phase on days listed one a line, such as `{"day": "t10-w4h-1"}`, with 10 seconds for the cost search, 5 for the fairness phase, 2 threads and 8 days at once:

```sh
cargo run --release -p scheduler-cli -- fairness yardstick <days.jsonl> 10 5 2 8
```

A line may name a cost `ceiling` in cents; without one it is 2% above the cost found. The table shows the busiest technician's share of their capacity on the yardstick days, averaged, before and after the phase.

| Technicians | Days | Before | After | Least possible | Proven fairest | Cost added (%) |
|:------------|-----:|-------:|------:|---------------:|---------------:|---------------:|
| 2 to 5      |   30 |  0.824 | 0.747 |          0.747 |       30 of 30 |           0.96 |
| 10          |   10 |  0.933 | 0.788 |          0.770 |        4 of 10 |           1.77 |
| 20          |   10 |  0.970 | 0.742 |          0.457 |        0 of 10 |           1.83 |

On 20 of these days the Java scheduler's fairness phase was recorded too. This table gives both the same cost ceilings and the same times.

| Technicians | Days | Java before | Java after | Rust before | Rust after |
|:------------|-----:|------------:|-----------:|------------:|-----------:|
| 5           |    4 |       0.924 |      0.854 |       0.938 |      0.784 |
| 10          |    8 |       0.953 |      0.887 |       0.942 |      0.756 |
| 20          |    8 |       0.969 |      0.844 |       0.964 |      0.674 |

The mean costs are within 0.4% of each other. Java left 30 of 251 routes in an order that costs more than it has to, $42.29 in all, and the engine 1 of 252, $0.30. The comparison shows the direction and not the size of the difference: Java evens out the variance and not the highest share, and it ran in a container with 2 processors while the engine ran natively.

Measure repairs with 2 seconds, 1 thread, 12 repairs of each yardstick day and 9 at once:

```sh
cargo run --release -p scheduler-cli -- repairs yardstick 2 1 12 9
```

Each repair gives one technician time off: the whole day, half of it or a few hours. `off=5` at the end gives it to five of them. The table shows how many repairs were possible, and how many of the others the engine knew to be impossible before its time was up. The mean time is about those.

| Technicians | Off | Repairs | Possible | Impossible for certain | Mean time (s) |
|:------------|----:|--------:|---------:|-----------------------:|--------------:|
| 2 to 5      |   1 |     360 |      243 |             117 of 117 |          0.02 |
| 10          |   1 |     120 |      120 |                    n/a |           n/a |
| 20          |   1 |     120 |      120 |                    n/a |           n/a |
| 10          |   5 |     120 |       99 |               13 of 21 |          0.31 |

Measure bookings by taking every visit out of the booked plan of its yardstick day and looking for windows for it again, one search at a time:

```sh
cargo run --release -p scheduler-cli -- booking yardstick 1 arrangements=2000
```

The table shows what a higher limit on the arrangements finds, with 8 windows of two hours for each visit, on an Apple M5 Pro on 2026-12-25. It counts the windows that have a place, in the day as it stands and after moving other visits. "Cheaper by" compares each place with the one found at a limit of 500. The moved visits are those that go to another technician, and the times are for one date.

| Technicians | Arrangements | Dates | Windows as it stands | Windows after moves | Cheaper by ($) | Moved visits | Median (ms) | p95 (ms) |
|:------------|-------------:|------:|---------------------:|--------------------:|---------------:|-------------:|------------:|---------:|
| 2 to 3      |          500 |   176 |         1188 of 1408 |        1333 of 1408 |            n/a |         1.90 |        0.22 |     0.56 |
| 5           |          500 |   200 |         1368 of 1600 |        1561 of 1600 |            n/a |         1.89 |        0.24 |     0.40 |
| 10          |          500 |   399 |         3020 of 3192 |        3146 of 3192 |            n/a |         2.04 |        0.27 |     0.51 |
| 20          |          500 |   800 |         6163 of 6400 |        6281 of 6400 |            n/a |         1.80 |        0.31 |     0.73 |
| 2 to 3      |         2000 |   176 |         1188 of 1408 |        1336 of 1408 |           0.48 |         1.90 |        0.28 |     0.64 |
| 5           |         2000 |   200 |         1368 of 1600 |        1567 of 1600 |          11.11 |         2.30 |        0.70 |     1.04 |
| 10          |         2000 |   399 |         3020 of 3192 |        3160 of 3192 |          14.46 |         2.76 |        0.79 |     1.31 |
| 20          |         2000 |   800 |         6163 of 6400 |        6317 of 6400 |          13.98 |         2.46 |        0.92 |     1.85 |
| 2 to 3      |        10000 |   176 |         1188 of 1408 |        1336 of 1408 |           0.48 |         1.90 |        0.28 |     0.65 |
| 5           |        10000 |   200 |         1368 of 1600 |        1571 of 1600 |          12.38 |         2.32 |        1.24 |     1.75 |
| 10          |        10000 |   399 |         3020 of 3192 |        3169 of 3192 |          16.91 |         2.81 |        2.16 |     3.17 |
| 20          |        10000 |   800 |         6163 of 6400 |        6339 of 6400 |          16.84 |         2.55 |        2.71 |     4.23 |

With 10000 every arrangement within two moves is weighed, and the search needs no more roads than with 500. The booked plans are far from the cheapest ones, so most of the saving is what a daily plan would find as well.

On 2,000 made-up bookings the Java scheduler and the engine did the same search, both on one thread of the same machine. The table has the time for the whole horizon of a booking, 1 to 3 dates, and the choice of its offers. The first pass runs twice in the Java times.

| Bookings                          | Count | Java median (ms) | Java p95 (ms) | Rust median (ms) | Rust p95 (ms) |
|:----------------------------------|------:|-----------------:|--------------:|-----------------:|--------------:|
| all, with limits of every size    |  2000 |             4.20 |        110.85 |            0.070 |         0.948 |
| usual limits, up to 4 technicians |   911 |             5.22 |         68.20 |            0.128 |         0.892 |
| usual limits, 7 to 9 technicians  |   193 |           104.11 |        451.93 |            0.679 |         1.825 |

This table compares the images of both schedulers as the VM runs them: over HTTP, with 2 processors and 2 GB each. It has twelve yardstick days, four of each size, in two rounds and in rotating order, on an Apple M5 Pro on 2026-12-25. The cost search had 10 seconds, the fairness phase 5 and the fairness budget was 2%.

| Technicians | Java over best (%) | Rust over best (%) | Java busiest | Rust busiest | Java time (s) | Rust time (s) |
|:------------|-------------------:|-------------------:|-------------:|-------------:|--------------:|--------------:|
| 5           |               4.67 |               1.61 |        0.834 |        0.811 |          15.1 |           0.7 |
| 10          |               4.46 |               1.82 |        0.834 |        0.788 |          15.2 |           9.3 |
| 20          |               4.30 |               1.64 |        0.836 |        0.750 |          15.5 |          15.1 |

The cost is that of the fairer plan, compared with the best plan known without a fairness phase. Rust's plan was cheaper in all 24 pairs, and in 22 its busiest technician was less busy as well. In the other two, both rounds of one day, the Java plan was fairer and cost 4.6% more than the best one. Every Rust answer had a lower bound. The memory peaked at 727 MB for Java and at 330 MB for Rust.

This table compares how long the calls about routes take, with the roads already in the store. Both services ran natively on one database, on an Apple M5 Pro on 2026-12-25, and were asked in turns. Each number is the median of 100 calls after 200 others.

| Call       | Technician-days | Visits | Java (ms) | Rust (ms) |
|:-----------|----------------:|-------:|----------:|----------:|
| evaluate   |              10 |     60 |       7.6 |       2.5 |
| geometry   |              10 |     60 |       2.4 |       1.6 |
| insertions |              10 |     60 |      18.5 |       4.2 |
| insertions |              70 |    350 |      95.6 |       7.4 |

This table compares the images of both schedulers in the booking pool, with 2 processors each and the settings of the VM. Eight offices with 9 technicians booked once a second each, on 5 dates that filled up. The numbers are the median of three rounds of 160 bookings, in rotating order and after a round to warm up, on an Apple M5 Pro on 2026-12-25. Selecting and confirming is the work of the database in both.

| Booking pool                      |  Java |  Rust |
|:----------------------------------|------:|------:|
| Search for offers, median (ms)    |  70.0 |  16.4 |
| Search for offers, p95 (ms)       | 125.0 |  20.9 |
| Select, median (ms)               |   6.7 |   6.6 |
| Confirm, median (ms)              |   7.7 |   8.0 |
| Processor time for a booking (ms) |  71.0 |   4.3 |
| Most memory (MB)                  |   856 |    12 |

## Checks

Run these before every commit, from this folder:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

The tests of the server need a Postgres in which they may create databases and roles. They look for it at port 55432, or where `SCHEDULER_TEST_DATABASE_URL` says, and make their databases in it new for each run. The names of these begin with `scheduler_rust_test`:

```sh
docker run --rm -d --name rust-scheduler-test-db -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:16
cargo test --workspace --locked -- --include-ignored
```

The tests hold the engine and the service to independent sources:

- `java_parity` replays the routes Java timed and requires the same cost, times, lunch and buffer use. For a route that does not hold it requires the same explanation.
- `oracle` tries every departure and lunch minute on 40,000 short days, among them trips that begin after the shift and paid limits that only hold by leaving into the buffer.
- `yardstick` prices the best known plans, most of which other code found.
- `best` finds the best plan of 1,000 small days, and of 600 more in progress, by trying every order of every split of the visits, and requires that no bound is above it.
- `fairness` finds the fairest plan of 400 small days the same way, at three cost ceilings each, and requires that no proof claims more than is true.
- `daily` works out what the policy asks for from every plan of 299 small days, at five settings each, and requires the same decision. It repairs 191 of them, and a repair may only be called impossible for certain when no plan exists.
- `booking` finds the best place in every window of 800 small dates by timing the whole day for every arrangement within two moves, and requires the same places. It chooses the offers of 400 bookings in the plainest way as well, and gives every day with offers to the checker.
- `java_booking` searches 150 bookings that the Java scheduler searched and requires the same windows at the same cost, without a move and with. Where both chose other places of the same cost, it requires that no technician is busier in the engine's.
- `replan` stops 1,000 small days at six moments each. Whatever the changed day allows must hold on the original day with the same past, and apart from the paid limit it must allow exactly what a simulation of the technicians does.
- The tests in `pricing.rs` compare pricing with every order of every set of visits on 12,000 days of one technician.
- `java_proposals` answers made-up requests that the Java scheduler answered when its search only found the current routes again. Two in three are sound and the others have one thing wrong somewhere. It requires the same digest, the same status and, apart from the words of a 400, the same text.
- `java_routes` does the same for requests to evaluate routes, to draw them and to find places for a job. It leaves out what the two schedulers say differently on purpose.
- `java_booking_days` reads 100 made-up requests for offers and what was stored of their dates, with held slots, moves that the host does not know of and faults. It requires that the service refuses the same snapshots as late as the Java scheduler does, that it goes on with the same state, and that the same slots are lost for the same reason. Both schedulers work on the same rows, so it must also write a state and an answer byte for byte as Java does.
- `booking_days` goes through the rules by which a held slot stands or is lost one at a time, and through the words of a refusal.
- `java_addresses` asks a made-up Nominatim about 200 addresses. It requires the searches that the Java scheduler makes and the house that it chooses, or none.
- `server` calls the program's API over HTTP with a real database and made-up services beside it. It covers tokens, answers that are kept, requests that are given back, a busy scheduler, a host that hangs up, a database that goes away, the queue, cancelling, commits, bookings, the metrics, what is deleted at night and the end of the program. A booking goes from its search to the receipt there, several at once and with dates that change in between. It takes every place that is offered for a job and requires that the day holds with it, at the cost that was told.
- `requests` has the words of a 400, which answers are kept, and what the Java scheduler has no answer to compare with: fractions of a second, the hour that freezes a day, and the two requests above that make it fail.

After an intended change to the Java scheduler, write the fixtures again from the repository root:

```sh
./mvnw -pl scheduler-service -am test -Dtest='EngineFixtureTest,ProposalFixtureTest,RouteFixtureTest,BookingFixtureTest,BookingDayFixtureTest,AddressFixtureTest' -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write
```

To write a larger set elsewhere, name one of the tests and add `-Dengine.fixtures.count=<cases>` and `-Dengine.fixtures.file=<absolute path>`. Replay the file by naming it in a variable:

- **Timed routes:** `ENGINE_FIXTURES` and `cargo test --test java_parity`.
- **Proposals:** `ENGINE_FIXTURES` and `cargo test --test java_proposals`.
- **Calls about routes:** `ENGINE_FIXTURES` and `cargo test --test java_routes`.
- **Stored booking days:** `ENGINE_FIXTURES` and `cargo test --test java_booking_days`.
- **Bookings:** `ENGINE_FIXTURES` and `cargo test --test java_booking`. In a large set the costs differ on a few dates, 2 of 12,000 in the last run. [Bookings call by call](#bookings-call-by-call) says why.
- **Addresses:** `ADDRESS_FIXTURES` and `cargo test --test java_addresses`.

### Bookings call by call

On 2026-12-25 both schedulers answered the same 32,012 booking calls over HTTP. Each of 800 made-up offices had a client at either scheduler, and the two made every call from the same stored state. After each call the answers and all that was stored were compared, and then the rows of one client replaced those of the other. An office has 1 to 12 technicians and 1 to 8 dates. It searches, selects, confirms and releases, now and then twice or with old facts. In between a dispatcher changes days, slots run out and receipts are not written. For half of the offices a road is as long there as back, and for the others each direction has its own detour.

A script named the cause of every difference:

- **2,293 of the 14,212 searches that both answered:** other windows, or other places for the same ones. See below.
- **380 releases:** releasing a confirmed offer ends the wait for its receipt.
- **20 searches and 3 confirms:** a route of the host does not hold. For a search the Java scheduler fails with a 500, and the Rust scheduler leaves that technician-day out. A confirm loses its slot in the Java scheduler. The Rust scheduler confirms it when that route is as the host has it, with no slots and no moves.
- **1 search:** an ended slot had left a move that no longer fits. The Java scheduler of that day fails with a 500.

The 2,293 searches were done again by the Java search and by the engine on the same facts. That gave exactly what each service had answered and stored, down to every technician, planned start and route. The table compares the cheapest place that each of them found in a window.

| Cheapest place of a window | Same road back | Another road back |
|:---------------------------|---------------:|------------------:|
| the same                   |          30066 |             26789 |
| another, at the same price |           6462 |              5657 |
| cheaper in Java            |             62 |                77 |
| cheaper in Rust            |             33 |                43 |
| only Java has one          |              0 |                 5 |
| only Rust has one          |              0 |                 1 |

- **Another price, 221 of 69,195 windows:** both searches go on from the cheapest arrangements and stop after 500. Of those that cost the same whole cents, Java goes on from the one with the lower variance, and the engine from the one that costs a fraction of a cent less. So they stop at different ones. A copy of the Java search that ranks them as the engine does finds the engine's price in all 221.
- **Other lists of offers:** an offer holds its slot, so which of two equal places comes first changes what else fits. With Java's places, and with ties settled as Java settles them, the engine makes Java's list in all 2,293 searches. The two lists have other prices in 312 of them. There the engine offers more windows 98 times and Java 29 times. Of the lists that are as long, the engine's costs less 147 times and Java's 38 times.
