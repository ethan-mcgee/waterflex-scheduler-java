# Scheduling policy, reservations and operations

This is the scheduling policy the public `/api/v1` calculations apply. [The integration guide](integration-guide.md) describes the interface, and measured behavior is in the API load results and solver experiments (`research/api-load.md` and `research/solver-benchmarks.md`, kept locally). The dispatcher still previews and manually applies optimization proposals. No same-day replanning, paid service migration or automatic dispatch apply is introduced.

Booking always uses common reservation arrangements and the bounded rearrangement search (`booking.search.variant=BOUNDED`, the default); the rollout flags that once gated them were removed. No booking path authorizes new overtime (see below). Daily optimization policy operates independently of booking.

## Customer promises and overtime

Bookings retain two-hour arrival windows, ten-minute offer expiry, the existing booking horizon and the service-date cutoff of **06:00 in the metro's own time zone** (the snapshot's `timeZone`). Offered windows start on the hour of that same clock. Qualifications, approved absences, technician paid/overtime limits, date-effective depot assignments and departure/return endpoint policies are hard constraints. Invalid or missing required scheduling facts fail explicitly.

A regular offer adds no overtime relative to the common reservation baseline. A day that already contains overtime can therefore accept another regular offer. Distinct choices are counted by service date and window start/end across the complete horizon before limiting the response to four offers. Several technicians serving one window do not create several choices.

New overtime is never offered under policy `zero-overtime-four-hour-v2`. `SchedulingPolicy.authorizeOvertime` validates its utilization inputs and always returns false, whatever the window count, confirmed utilization or search completion; the prohibition survives algorithm rollback and saved settings. The `regular_window_threshold` and `confirmed_utilization_threshold` settings are still validated, fingerprinted and reported, but they do not authorize overtime. Allowing overtime offers again requires a separate business decision and a new policy version. The window threshold still decides when capacity is abundant enough for optional fairness refinement (more distinct regular windows than the threshold). Eligibility is service qualification plus the effective metro assignment on each date. Regular capacity is the smaller of the daily paid limit and regular working minutes after the union of approved absences. Zero-capacity dates are excluded. Consumed capacity includes confirmed work for every service and is capped per technician/date before aggregation. Active holds constrain feasibility but are not confirmed demand; a refresh excludes the requesting job's old alternatives.

Deadline exhaustion, routing failures and incomplete snapshots are reported as incomplete search, not as a lack of capacity. Completed bounded search describes the configured neighborhood, not proof of global infeasibility. Only regular choices are offered, up to four. Offers issued under earlier policy versions may carry a persisted overtime authorization; confirmation still checks feasibility, reservation compatibility and technician limits.

## Cost, workload and acceptance

Booking and daily optimization use different rules after hard feasibility and reservation protection.

Booking considers only candidates that add no overtime, then ranks them strictly by incremental operating cost against a consistent reservation baseline. Fairness only breaks exact cost ties, followed by window, technician and route order. Booking applies no cost allowance: a fairer candidate that costs one cent more is not preferred.

Daily optimization uses total daily cost. Its reference phase minimizes overtime, then cost. Its fairness phase keeps the reference overtime and permits cost up to `floor(referenceCost * (1 + fairness_cost_allowance))`, normally 2 percent above the cost found by the reference phase (not above the current schedule). Zero or negative reference cost gets no positive allowance.

Unfairness is decimal capacity-weighted variance of paid workload divided by available regular capacity. Paid workload includes service, directed travel and paid waiting. Idle technicians qualified for at least one service in the day's demand remain in the comparison. Sibling offers do not count as additional customer jobs. Reports include each technician's workload/capacity/utilization and maximum utilization. Fairness cannot relax skills or availability.

The fairness measure study (PR 187, `research/solver-benchmarks.md`) measures candidates beside this policy, all experiment-only (`FairnessMeasures`) and none a client choice. Two compute the same variance more cheaply: in binary64 over the fleet, and from exact running sums updated per move. Four change what fairness means: the highest utilization, the spread between the highest and lowest, the capacity-weighted mean absolute deviation, and Timefold's load balance over utilization. Each candidate counts the same technicians and is accepted on its own measure in the study. Production carries the variance as option b (PR 189, described below) and it is the only fairness objective a client runs.

The load balance head to head (PR J, `research/solver-benchmarks.md`, report `research/load-balance-2026-10-23/`) tested whether Timefold's load balance should replace b, on 120 distinct days at 15 s and 30 s, against a rule written before the run. It did not meet the rule at either budget, so the owner kept b as the default, and its solver option (`TABU_KOPT_LOAD_BALANCE`) was removed from main on 2026-10-26; the load balance stays one of the five measures studies read (`FairnessReadings`). On days where every technician has the same hours the two rank plans the same way, and load balance's search ran at 0.86x to 0.90x of b's. On mixed shifts they differ, because the variance counts a 9-hour technician's gap 2.25 times a 4-hour technician's while load balance counts every technician once. Whether fairness should count each technician once is a question for the owner and dispatch; if the answer is yes, the measure would be built as b with equal weights rather than with the collector.

Every arrangement uses canonical timing that minimizes overtime, then late-arrival buffer use, then modeled operating cost and avoidable waiting, with the earliest equivalent departure. Forward and backward timing bounds respect exclusive arrival-window ends, returns and absence-separated intervals. Fairness never adds artificial waiting. Each working segment's departure and return are persisted and used by dispatch geometry and timelines.

The late-arrival buffer (spec 1.9.0, `PlanFacts.ArrivalBuffer`) keeps arrivals away from the end of the promised window, so a long repair, a break or a fuel stop does not make the technician late. Each client sets a percentage of the window with a floor and a cap on the Optimizer Settings page (portal default 25 percent, at least 15 and at most 60 minutes):

- **Size:** the buffer is the window's whole minutes times the percentage, rounded down, held between the floor and the cap, and never more than half the window, so the buffered deadline stays after the window opens. A 14:00 to 15:00 window has a 15-minute buffer and a deadline of 14:45; a 4-hour window has a 60-minute buffer.
- **Use:** an arrival at or after the deadline uses the buffer for its floored seconds past the deadline plus one, the same reading as lateness. Arriving inside the buffer is not a violation: a job that fits only inside its buffer is still planned.
- **Ranking:** buffer use ranks below every hard rule, below unassigned visits and below overtime, and above fairness and cost. The reference and repair phases minimize it on soft level 1; the fairness phase holds it at or below the reference with hard level 4.
- **Timing:** delaying a departure to absorb waiting stops at the deadline instead of the window end, so the timing no longer plans an arrival at 14:59 in a 14:00 to 15:00 window when 14:44 costs the same. Only a route that would otherwise be refused for its paid minutes while it still has waiting may leave later than that, and it then spends the least buffer that fits.
- **Booking:** a window is offered only when it adds no buffer use over the day's confirmed arrangement.
- **Absent:** a snapshot without `rates.arrivalBuffer` has no buffer, and timing, scores and acceptance are those of model v3.

The unpaid lunch break (spec 1.13.0, `TechRoute.Lunch`) gives a technician-day a lunch of a set length, taken at a stop on the side of a drive the client chooses, starting no earlier than the window's start and ending no later than its end. Each client sets one rule on the Optimizer Settings page (off by default; the owner's example is one hour between 10:30 and 13:30, lunch then drive), and the scheduler picks each technician's own time:

- **Dated rule:** the client's rule is versioned by date (`client_lunch_rule`); each date takes the version in effect on it, and a change starts the day after the booking horizon, or sooner only when no booked day that holds would stop holding (`web/lib/lunchRuleChange.ts`, see [dealerships](dealerships.md#lunch-rule-versions)).
- **Skip rule:** the portal sends a day's lunch only when the client's rule on that date has it on, the shift contains the whole window and no approved absence overlaps it (touching does not count, `web/lib/lunchBreak.ts`). The scheduler refuses an invalid lunch with a 400 and never drops one silently, except that a repair adding time off over a day's lunch drops it (`PlanCopies.withAbsence`), as the skip rule would.
- **Place:** lunch is taken at a stop, never during a drive. At a customer it is on the side of the drive that the lunch's order (`TechRoute.LunchOrder`) names: lunch then drive (`LUNCH_THEN_DRIVE`, the portal's default) eats after the job and then drives on, and drive then lunch (`DRIVE_THEN_LUNCH`) drives to the customer and eats before the job. Under either order the lunch may also be taken off the clock, at the start point before the first drive out or at the end point after the last drive back, so a day whose work all falls before or after the window pays no idle time for it. It absorbs waiting, so time before a window opens can become lunch.
- **Relaxed walk:** a route with no valid timing reads its penalty from `RouteTimeline`'s relaxed walk, which takes the lunch only at places the order allows, so a walk that breaks no rule is always a valid timing.
- **Pay:** lunch is inside the shift but unpaid. Paid minutes are the working segment's length less the lunch inside it, so lunch counts toward neither `maxPaidMinutes` nor overtime, and `SchedulingPolicy.regularCapacity` is the open time less the lunch.
- **Rule:** lunch is hard. A route with no room for it scores its overrun on hard 1 ("Unpaid lunch break overrun seconds", the seconds by which the lunch would end past its latest end), and a booking offers only windows that leave it room.
- **Timing:** among timings equal on overtime, buffer use, cost, waiting, paid minutes and departure, the earliest lunch wins. `RouteTimingSearch` and `RouteEvaluator` each enumerate every placement the order allows and must agree exactly with a minute-grid oracle that lists the allowed places on its own (`RouteTimingOracleTest`).
- **Kept starts:** a route evaluation with `keepPlannedStarts` (`RouteEvaluator.evaluateAtPlannedStarts`, `PlannedStartTiming`) keeps every visit at its planned start and places only the lunch, so a changed lunch rule moves the lunch and never an arrival. Each start must lie in its window and each visit inside one working interval, reached in sequence; the technician leaves as late as reaches the first stop and drives back after the last. The lunch starts as early as its place allows, except before a segment's first job, where it ends as that job starts, and the places are ranked by the timing order above. The job after a lunch starts at the same time under either order, so switching the order moves the lunch by the drive beside it, and a day stops holding only when that pushes the lunch out of its window. It must agree exactly with a minute-grid oracle that walks every departure, lunch start and allowed place on its own (`PlannedStartOracleTest`), and a day the scheduler timed, kept at its own starts, keeps its timing. Each route holds or not on its own: one that does not is listed with its reason (`UnheldReason`: no room for the lunch when it holds without it, planned starts not kept, or not qualified) and the others are still routed, so one technician without room never hides another's lunch.
- **Absent:** a day without lunch is timed exactly as before.

Cost remains integer cents rounded once after aggregating regular paid minutes, overtime paid minutes and road mileage. It is modeled operating cost, not customer price or a claim about actual payroll. Road seconds, configured buffer seconds and whole-minute rounding are reported separately; buffers are unchanged. Remaining candidate ties use lower cost, fewer changed existing assignments, earlier customer window, technician ID and route order.

Ordinary preview and locked apply use the same comparison, `SchedulingPolicy.compare`. Any candidate with overtime is rejected (`OVERTIME_PROHIBITED`), even one that reduces overtime: reducing a day from 90 to 20 overtime minutes is recorded as a diagnostic improvement with a policy rejection, and the schedule stays unchanged. A zero-overtime candidate that removes existing overtime is accepted as `OVERTIME_REDUCTION`. When the validated reference still has overtime, the fairness phase is skipped (`SKIPPED_REFERENCE_OVERTIME`) because no candidate preserving that overtime could be accepted. Otherwise a candidate must be independently feasible, within the cost ceiling, use no more late-arrival buffer than the reference (and, unless it removes overtime, than the current schedule), and improve overtime, buffer use, fairness or cost; a cheaper proposal does not displace a fairer baseline that is inside the cost allowance. The rejection codes are `OVERTIME_PROHIBITED`, `OVERTIME_TARGET_MISMATCH` (the candidate keeps more overtime than the reference proved possible), `BUFFER_REGRESSION` (the candidate uses more buffer than the reference, or more than the current schedule without removing overtime), `COST_CEILING_EXCEEDED`, `FAIRNESS_REGRESSION_WITHIN_ALLOWANCE` and `NO_POLICY_IMPROVEMENT`; the acceptance codes are `OVERTIME_REDUCTION`, `BUFFER_IMPROVEMENT`, `FAIRNESS_IMPROVEMENT` and `COST_REDUCTION`. A daily calculation reports the code it decided on as its reason, or `NO_VALID_CANDIDATE` when no plan found passed independent validation; the public proposal adds a sentence after the code. Paid time includes return travel to the end-of-day endpoint.

Repair proposals must also have zero overtime at preview and apply. Overtime is never assigned, so there is no dispatcher approval for repair overtime: the time-off approve request carries no body fields and rejects any overtime flag. A repair that would need overtime stays unapplied and needs manual resolution. Limits remain hard. The `time_off_request.additionalOvertimeApproved` column is kept only for historical rows; new approvals leave it false.

### Numeric contract

The daily search score has six hard and three soft levels (`DayScores`), compared in order, so no lower level can make up for a higher one. Every level is an integer count except one:

| Level                   | Quantity                                                                      | Unit                                                |
| ----------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------- |
| hard 0, categorical     | missing qualifications, unreachable directed roads                            | count                                               |
| hard 1, quantitative    | window lateness, absence and return violation, capacity excess, lunch overrun | seconds (capacity excess is whole minutes times 60) |
| hard 2, unassigned      | unassigned visits                                                             | count                                               |
| hard 3, overtime target | deviation from the reference overtime (fairness phase)                        | minutes                                             |
| hard 4, buffer ceiling  | buffer use above the reference (fairness phase)                               | seconds                                             |
| hard 5, cost ceiling    | cost above the ceiling (fairness phase)                                       | cents                                               |
| soft 0, phase objective | overtime (reference phase), or the workload variance (fairness phase)         | minutes, or the variance in units of 1e-9           |
| soft 1, buffer          | late-arrival buffer use                                                       | seconds                                             |
| soft 2, cost            | modeled operating cost                                                        | cents, at most `Monetary.MAX_CENTS` (2^53)          |

The production score is `BendableScore`, a `long` per level (Timefold docs 12.2.4), under score model `bendable-decimal-repair-v5`. Model v5 adds the unpaid lunch overrun to hard 1 and changes nothing for a day without lunch; previews stored under v4 read as stale. Model v4 added the two buffer levels to v3; the other levels carry the same integers as before, and with no buffer the two new levels are zero, so every pair of plans compares as it did under v3. Only the version string crosses the wire (datasets, calculation protocol 5, daily outcomes), never a score value, and previews stored under v3 read as stale. Acceptance (`SchedulingPolicy.compare`) always reads the DECIMAL128 variance (34 significant digits) that `SchedulingPolicy.fairness` computes, whatever the search carried.

The cost level is exact in long arithmetic because the cost rates are narrowed to fit it (spec 1.7.0, `Monetary`):

- **The contract:** Each rate has at most four decimal places; `regularHourly` and `overtimeHourly` are at most 500 and `mileagePerMile` at most 25. The API, the dataset reader, booking snapshots and every fact revision refuse anything else. `travelBufferPct` is not a cost rate and keeps its own rules.
- **The arithmetic:** Each rate is a whole number of 1e-4 units (`Monetary.Rates`). The fleet's cents are its summed paid minutes, overtime minutes and meters priced once and rounded half up, exactly as the decimal form `Monetary.cents` computes them: the same cents (cost model `exact-fleet-half-up-v3`), the same single rounding boundary. The timing search orders candidate timings by the same integer numerator.
- **The range:** At the caps a day's cost fits a long for up to about 11 million paid minutes and 5.9 million km of driving (about 7,600 technicians on full 24-hour days). A larger day is refused ("Fleet cost exceeds the cost model's range"), never approximated or priced another way.
- **The independent evaluators** (`RouteEvaluator`, `DayScoreCalculator`, `SchedulingPolicy`) keep the decimal form, so `ScoringExactnessTest` and `MonetaryTest` compare the two.

The search carries the variance as option b of the fairness measure study (PR 187) defined it (`RouteScoringFacts.fairnessUnits`). This is the scaled-integer form Timefold's documentation recommends over floating point in a score (12.1.10), keeping more decimal places than its load balancing chapter asks of `unfairness` to avoid score traps (15.2.1):

- The variance is computed in binary64 from the same workloads and the same formula as `SchedulingPolicy.fairness`, with the capacity and paid-minute sums as exact longs. It is then rounded once, half up, to units of 1e-9 and carried as that exact decimal (scale 9). A move never accumulates binary error: each evaluation computes from the sums.
- A variance outside the range a long can carry (2^62 units) throws, so it never wraps.
- The tie tolerance: the objective can tie two plans whose variances differ by less than a unit, and with binary64's error (far below a unit) can order two plans the other way round only when their variances differ by less than two units and they are equal on every other level. The tolerance can change which plan the search returns, never whether a plan is accepted.
- The margin is wide for whole-minute changes. Moving one paid minute between two technicians of equal capacity `c` in a fleet of `n` changes the variance by at least `2 / (n * c^2)`. That is 1.7e-7 (170 units) at 50 technicians of 480 minutes, and 1.9e-8 at a full 24-hour capacity. Unequal capacities can bring two variances closer, and that is what the tolerance covers.
- `FairnessUnitsTest` checks the contract on fixtures of 20 and 50 technicians and the small case, over fairness-phase plans and random moves of each:
  - The objective is within a unit of the decimal variance.
  - Every pair of plans of one scoring target is ranked as the decimal variance ranks it, but for the tolerance.
  - A hand-checked fleet gives the exact units; a difference below half a unit reads as a tie.
  - 50 technicians at extreme utilizations stay inside the long range.
  - Every long level equals the one rebuilt independently of the constraint streams: hard levels from each route's full evaluation and the unassigned count, the cost from `DayScoreCalculator`'s decimal cents, and the objective as overtime minutes or the decimal variance to within a unit.
- Load balance (experiment only) carries `unfairness` in units of 1e-6, the six places Timefold's load balancing chapter keeps (15.2.1). The collector already gives six places, so the scaling is exact, and a seventh place would be refused rather than rounded.

The score representation study (CR08) also measured a long score, the experiment-only variant `TABU_KOPT_LONG_SCORE` in commits `ec0efc4` and `fa62792`; it is not in the production build. With the variance carried as units, every level is now an integer, so a long score is exact on every level.

The route timing (`RouteTimeline`, `RouteTimingSearch`) runs on long nanoseconds after the route's shift start, not on `Instant` and `Duration`:

- It is exact for any instant the API admits, fractional seconds included.
- The readings are `Duration`'s own: lateness and late-arrival buffer use are whole seconds floored plus one second, and an availability violation rounds part of a second up to a whole one. Paid, waiting and overtime minutes are the floored seconds divided by 60 toward zero.
- Arrivals are instants again on the way out.
- A route whose times lie more than 292 years from its shift start throws `ArithmeticException` rather than evaluating.
- `ScoringExactnessTest` (same score, moves, arrangement and independent evaluation as before) is the gate for this.

## Planned policy for the Rust scheduler

Decided by the owner on 2026-12-24 and not in force: everything above describes the Java scheduler, which stays in production until each API path moves to the Rust scheduler (`scheduler-rs/`). The Rust scheduler keeps every rule above except the ones listed here.

- **One objective:** the score levels become one integer, the modeled operating cost plus a weight for each second of buffer use plus a prize for each unassigned visit. The weights are derived for each day from upper bounds on its cost and buffer use, so no saving in cost outweighs a second of buffer use and nothing outweighs a required visit. The ranking of plans that hold is the one above.
- **Hard rules:** qualifications, windows, absences, paid limits, lunch room and zero overtime are limits the search never crosses. While it searches, a visit that fits nowhere is left out, at the price above. A plan that leaves out a visit is never returned.
- **Fairness:** the measure becomes the highest utilization of any counted technician, and lower is fairer. It replaces the capacity-weighted variance. Who is counted, how workload and capacity are read, the cost ceiling from `fairnessBudget` and the buffer ceiling stay as they are. The variance can fall when a route is lengthened; the highest utilization cannot.
- **Fairness of a booking:** between places that add the same whole cents, the one wins whose busiest technician is least busy, counted among the technicians whose day changes. It replaces the change in the variance. Window, technician and position follow as above, and held slots still do not count as work.
- **Lower bound:** a daily plan also reports a cost no plan for that day can beat (`costLowerBoundCents`, contract 1.15.0). When it was not worked out in the search time the field is left out, never filled with a number.
- **Search time:** a search ends before its seconds are over once its plan is proven to be the best one, and a repair once it is certain that a visit has no place. The seconds that a cost search leaves go to the fairness phase. `unimprovedSearchSeconds` keeps its meaning.
- **Time:** plans are in whole seconds. A window, shift or lunch that begins or ends within a second is tightened to the whole seconds inside it, and an absence is widened to the whole seconds around it, so a plan that holds for the engine holds for the facts that were sent. The Java scheduler plans with the fraction.

These changes that a host can notice need WaterFlex Software's agreement before a path moves. Contract 1.15.0 describes the lower bound, `dailySearch` and the search time, and contract 1.16.0 the day that does not hold:

- **Fairness decisions:** the codes `FAIRNESS_IMPROVEMENT` and `FAIRNESS_REGRESSION_WITHIN_ALLOWANCE` stay and are decided on the highest utilization, so the two schedulers can judge the same plan differently. The proposal carries no fairness value today, so no field changes its meaning.
- **Lower bound:** `costLowerBoundCents`, a new optional field on the daily proposal.
- **`dailySearch`:** the three Timefold searches do not exist in the Rust scheduler. The field stays required and accepted, and has no effect.
- **Search time:** a search always spends its whole time today unless `unimprovedSearchSeconds` ends it, and a repair always does. Neither will any longer.
- **Values of the wrong type:** the Java scheduler takes a few that the contract does not allow, and the Rust scheduler answers them with a 400. These are a number or a truth value where the contract has text, spaces around an enum's name, a date or an instant, an instant as a number of seconds, and a blank text for a number that may be left out.
- **Routes that do not hold:** the `costCents` of an evaluation with `feasible: false` stays a diagnostic reading. It becomes the cost of driving every route anyway, where the Java scheduler stops at the first visit that a route cannot reach.
- **Drawings:** when no road reaches a place, `/api/v1/routes/geometry` answers with a 422 `INCOMPLETE_FACTS` that names the technician, where the Java scheduler answers with a 503 that asks to try again. The routes come in the order of the technicians' IDs and no longer in that of the request.
- **Bookings beside a day that does not hold:** a technician-day whose own appointments do not hold is left out of the search and listed in `skippedTechnicianDays` with the reason `CURRENT_ROUTE_INFEASIBLE`. The Java scheduler fails the whole search with a 500. The slots that are held on other technician-days of the date stand and can be confirmed, as long as no move was made for them on that day.
- **Windows of a shift that starts within an hour:** they start on the hour, as the contract says. The Java scheduler starts them at the minute of the shift.
- **Versions out of range:** a booking whose snapshot has a `lastModified` before 1970 or after 2262 gets a 400. The Java scheduler answers it with a 500.
- **Commits sent twice:** a commit that is sent again while the first call is still being answered waits and gets the same receipt. The Java scheduler answers it with a 429.

## Search and reservation lifecycle

Search loads immutable full-horizon facts, route baselines, effective intervals, configuration, schedule/reservation versions and routing identity. Candidate and solver move scoring perform no database or network operations. Sparse routing is fetched between search phases. The regular search starts with insertion, then uses same-date relocation, pair swaps and reversal when scarcity needs further investigation. Defaults are six promising routes including least-utilized eligible capacity, depth two, beam eight and 500 arrangements per window. Work proceeds in horizon rounds. Optional fairness refinement after abundant insertion choices has a separate cooperative limit (2000 ms by default) within the original deadline.

A persisted metro/date arrangement supports confirmed appointments and every active conservative hold placeholder together. Offers can depend on pending reorder/reassignment without immediately moving confirmed appointments. Dependencies protect technicians, services and dated endpoints needed by that common arrangement. Ordinary batch optimization remains blocked by relevant holds.

Confirmation locks current arrangements and versions in consistent order, replaces the chosen placeholder, releases siblings, independently validates confirmed work and remaining holds, and atomically writes required assignments, route order, segment times and version increments. Repeated confirmation returns the existing appointment. A stale snapshot retries at most once within the original search budget.

A regular offer can transfer existing overtime between routes while adding no net overtime. Confirmation preserves its persisted nonpositive issuance delta and independently validates against the current complete reserved arrangement. This remains valid when another customer's confirmation has already applied the dependent reassignment. The selected offer and its issuance metric are reread inside the commit lock; a changed metric conflicts. Missing historical metrics do not become zero and retain the conservative marginal overtime check. A positive delta does not establish a regular reservation, and all technician limits remain hard.

Refresh, release, expiry, cancellation and test purges also validate the remaining arrangement. Removing a stop can be unsafe with directed nonmetric travel, so removal is not treated as automatic proof of feasibility. An unsafe mutation is rejected without partially changing the protected arrangement. Background expiry rotates through failures for retry and yields to customer demand. Persisted strict JSON, relational dependencies and version checks retain guarantees across process restarts.

The five-second search budget starts with a validated job/address. Exploratory work ends by four seconds, leaving the final second for independent validation and publication. Queueing, routing waits, pool admission, SQL locks/statements and commit acknowledgement share the deadline. Expensive work is admitted at two searches per instance, or one on a single available CPU, with a queue of at most 16 and one background optimizer. Bookings have priority over queued background work. Snapshots and solvers are never shared mutably.

A host cancels a running search, confirm or proposal with `DELETE /api/v1/requests/{requestId}` on the replica running it; the call then answers 409 `CANCELLED` and stores nothing. Publication checks the deadline and cancellation under locks, so a cancelled or expired search never publishes a usable reservation.

## Configuration

Every policy rule is the client's own and arrives in `Snapshot.policy` with each calculation; the scheduler holds no policy settings (the shared `omaha_setting` table was dropped). The rules are included in configuration fingerprints:

| `Snapshot.policy` field  | Meaning                                                                              | Portal starting value |
| ------------------------ | ------------------------------------------------------------------------------------ | --------------------: |
| `regularWindowThreshold` | 0 to 1000; distinct regular windows above which the booking refinement is kept short |                     2 |
| `fairnessBudget`         | 0 to 1; daily fairness phase only, booking uses no allowance                         |                  0.02 |
| `bookingDeadlineMs`      | 1000 to 5000; booking search and confirm deadline at the scheduler                   |                  5000 |

The portal sends 5000 for every client's `bookingDeadlineMs`, which is not a setting. The other two are on the Optimizer Settings page.

There is no utilization threshold. It only fed the overtime authorization, which the zero-overtime policy always refuses, so it was removed with calculation protocol 3.

Spring properties can be supplied as command-line arguments or their standard environment-variable equivalents:

- **`booking.search.variant`:** `BOUNDED`; the booking search variant (bounded rearrangement after insertion).
- **`booking.search.refinement-ms`:** 2000 (`SCHEDULER_BOOKING_REFINEMENT_MS`, 250 before 2026-10-20); optional abundant-capacity refinement, range 0..3000; a client's `policy.bookingRefinementMs` replaces it, and it is skipped while booking requests are queued.
- **`booking.search.publish-reserve-ms`:** 1000 (`SCHEDULER_BOOKING_PUBLISH_RESERVE_MS`); the part of a client's `bookingDeadlineMs` kept back from exploration to validate, prepare and publish the offers, range 800..1000; the request log's `commitMs` says how much of it a search used.
- **`scheduler.search.capacity`:** 0 selects CPU-aware one/two default.
- **`scheduler.search.queue-limit`:** 16; bounded queue.
- **`scheduler.search.confirm-slots`:** 1 (`SCHEDULER_SEARCH_CONFIRM_SLOTS`); slots beyond the capacity open to confirms alone, 0 to the capacity; confirms start before waiting searches in any case.
- **`routing.ch.enabled`:** true (routing-service, `ROUTING_CH_ENABLED`); serves the map version's contraction hierarchy graph (`graph-ch-car-v1`, prepared beside the flexible graph by `infra/prepare-map.ps1`); false serves the flexible graph with another routing identity.
- **`routing.graph.read-only`:** true (routing-service, `ROUTING_GRAPH_READ_ONLY`); loads the prepared graph without writing or locking it, so the map volume is mounted read-only, and refuses to start when the graph is missing instead of importing one; only map preparation (`routing-prepare`) sets it false.
- **`routing.parallelism`:** 0 (routing-service, `ROUTING_PARALLELISM`): the pairs of one request are routed on this many threads at once, 0 meaning the processors available.
- **`routing.identity-ttl-ms`:** 2000 (scheduler, `ROUTING_IDENTITY_TTL_MS`): how long a fetched routing identity is trusted before `/health` is asked again; the routing service still checks the identity on every call and a 409 drops it.
- **`routing.flights.threads`, `routing.flights.queue`:** 8 and 64 (scheduler): batches of legs fetched from a metro's routing service at once, and batches that may wait; a batch that finds the queue full is refused as busy.
- **`spring.datasource.hikari.connection-timeout`:** 250 ms.
- **`spring.datasource.hikari.validation-timeout`:** 250 ms.

Start with the default admission capacity (`SCHEDULER_SEARCH_CAPACITY`; the VM compose sets 2) and measure before raising it; [the operations runbook](operations-runbook.md) lists the scaling levers. Budget database connections across scheduler replicas; search admission alone does not bound every replica's idle pool. A configuration or road graph change invalidates stale search and proposal provenance and requires a fresh search or proposal. CH uses a separate graph directory and routing identity; disabling it returns to the original graph artifact, and either switch leaves the route cache cold.
