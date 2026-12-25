# Rust engine

The engine that will plan technician days in place of Timefold, and the workspace for the service that will replace the Java scheduler. No service runs it yet. The policy it implements is in [docs/scheduler-policy.md](../docs/scheduler-policy.md), "Planned policy for the Rust scheduler".

## Layout

- **`crates/engine/`:** The library, with no I/O:
  - `day.rs`: the versioned JSON form of a day and its validation.
  - `problem.rs`: a day as the search reads it, with working intervals and leg tables.
  - `cost.rs`: the exact cost and the one weighted number that ranks plans.
  - `timing.rs`: the cheapest timing of one technician's route.
  - `segment.rs`: a constant-time lower bound that rejects most moves that cannot hold.
  - `search.rs`, `plan.rs`: the daily search and the routes it changes.
  - `pricing.rs`: every route of one technician that is worth more than it costs.
  - `generate.rs`: the lower bound, and the best plan that can be made of all routes seen.
  - `interrupt.rs`: stops the integer solver when a search is cancelled. This is the only unsafe code.
  - `checker.rs`: an independent check of a finished plan. The check reads the day as given and calls nothing from the timing or the derived tables.
- **`crates/cli/`:** `scheduler-cli`, which runs the engine on day files.
- **`fixtures/`:** Routes timed by the Java scheduler. `EngineFixtureTest` in `scheduler-service` keeps them equal to what Java says.
- **`yardstick/`:** 50 made-up days from the algorithm review of 2026-12-24, with the best known plan of each and a proven lower bound on its cost (`best.json`). The bounds come from other code, so they check the ones worked out here. That code proved 43 of the plans best; the engine has since found better plans for six of the others.

## The day format

Version 1 is defined by `crates/engine/src/day.rs`. Times are whole seconds after an origin the writer chooses, legs are `[minutes, meters]` with the travel buffer included, and rates are in units of 0.0001 dollars. A field that may be null must still be written: a day that leaves out a technician's `lunch` is refused, not read as a day without lunch.

These fields are reserved and refused by name until the engine supports them:

- `availableFrom` of a technician, for replanning a day in progress
- `capacity` of a technician and `load` of a visit, for parts
- `prize` of a visit, for optional jobs
- `startsWith` of a visit, for jobs that need two technicians

## Building

The engine solves linear and integer programs with [HiGHS](https://highs.dev), which is C++ and is compiled from the sources its crate carries and linked in statically. A build needs CMake, a C++ compiler and `libclang`. macOS has the last two in the Xcode command line tools. No Windows build has been tried yet.

## The search

`search` starts from the day's own routes. In each iteration it takes a few runs of neighboring visits out of the plan and puts each visit back where it adds least, then keeps the new plan or undoes it. It accepts a worse plan often at first and rarely at the end. This is the ruin and recreate of Christiaens and Vanden Berghe, "Slack Induction by String Removals for Vehicle Routing Problems" (Transportation Science, 2020).

- **Every rule holds at every step.** A visit that fits nowhere is left out, at a price above every other, and is tried again in each iteration.
- **Few routes are timed.** A route answers where a visit fits best once, and the answer is kept under a hash of the route. A new question bounds every place in constant time and times only the places that can still win.
- **Threads** search on their own and exchange plans after a fixed number of iterations. With an iteration limit and no time limit, the same day, seed and thread count give the same plan.

## The lower bound

Half of the time (`proof` in `Tuning`) goes to route generation, first after a short search and again at the end. It answers how far a plan can be from the best one:

1. A linear program picks the cheapest mix of the routes seen so far that covers every visit. Its prices say what each visit is worth.
2. Pricing looks for routes that are worth more than they cost, one technician per thread, and adds them. When there are none left, the program's value is a lower bound on the cost of every plan.
3. An integer program picks the best plan from every route cheap enough to be in a better one. When it finishes, the plan is proven best and the search ends early.

`Found.bound` is that bound in cents, or `None` when it was not worked out in the time:

- **What it covers:** plans that leave out no more visits and use no more buffer and overtime than the plan returned. A plan that uses none of these and costs no more than its bound is the best there is.
- **How it is computed:** in whole numbers from the program's prices, which are rounded first. Any prices give a bound that holds, so the solver's rounding can make it looser but not wrong. Only the last step, the integer program, relies on the solver's own tolerance, and a thousandth of a cent is given away for it.
- **Where it is loose:** a late arrival within the buffer is not charged for, so the bound is lower than it could be when a plan uses the buffer.
- **Where there is none:** on a day with a time that is not on a whole minute, and where one technician could do more than 128 visits.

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
| 10          |        1 |           0.072 |        0.000 |          40 of 40 |    28 of 40 |
| 20          |        1 |           0.108 |        0.095 |          13 of 40 |     0 of 40 |
| 10          |       10 |           0.019 |        0.000 |          20 of 20 |    19 of 20 |
| 20          |       10 |           0.029 |        0.018 |          20 of 20 |     9 of 20 |

## Checks

Run these before every commit, from this folder:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

The tests hold the timing and the bound to independent sources:

- `java_parity` replays the routes Java timed and requires the same cost, times, lunch and buffer use.
- `oracle` tries every departure and lunch minute on 20,000 short days.
- `yardstick` prices the best known plans, most of which other code found.
- `best` finds the best plan of 1,000 small days by trying every order of every split of the visits, and requires that no bound is above it.
- The tests in `pricing.rs` compare pricing with every order of every set of visits on 12,000 days of one technician.

After an intended change to the Java timing, write the fixtures again from the repository root:

```sh
./mvnw -pl scheduler-service -am test -Dtest=EngineFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write
```

Add `-Dengine.fixtures.count=<routes>` and `-Dengine.fixtures.file=<absolute path>` to write a larger set elsewhere, and name that file in `ENGINE_FIXTURES` to replay it with `cargo test --test java_parity`.
