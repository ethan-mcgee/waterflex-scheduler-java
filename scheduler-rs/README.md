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
  - `checker.rs`: an independent check of a finished plan. The check reads the day as given and calls nothing from the timing or the derived tables.
- **`crates/cli/`:** `scheduler-cli`, which runs the engine on day files.
- **`fixtures/`:** Routes timed by the Java scheduler. `EngineFixtureTest` in `scheduler-service` keeps them equal to what Java says.
- **`yardstick/`:** 50 made-up days from the algorithm review of 2026-12-24, with the best known plan of each and a proven lower bound on its cost (`best.json`). 43 of the plans are proven best. The search here has since found better plans for five of the others.

## The day format

Version 1 is defined by `crates/engine/src/day.rs`. Times are whole seconds after an origin the writer chooses, legs are `[minutes, meters]` with the travel buffer included, and rates are in units of 0.0001 dollars. A field that may be null must still be written: a day that leaves out a technician's `lunch` is refused, not read as a day without lunch.

These fields are reserved and refused by name until the engine supports them:

- `availableFrom` of a technician, for replanning a day in progress
- `capacity` of a technician and `load` of a visit, for parts
- `prize` of a visit, for optional jobs
- `startsWith` of a visit, for jobs that need two technicians

## The search

`search` starts from the day's own routes. In each iteration it takes a few runs of neighboring visits out of the plan and puts each visit back where it adds least, then keeps the new plan or undoes it. It accepts a worse plan often at first and rarely at the end. This is the ruin and recreate of Christiaens and Vanden Berghe, "Slack Induction by String Removals for Vehicle Routing Problems" (Transportation Science, 2020).

- **Every rule holds at every step.** A visit that fits nowhere is left out, at a price above every other, and is tried again in each iteration.
- **Few routes are timed.** A route answers where a visit fits best once, and the answer is kept under a hash of the route. A new question bounds every place in constant time and times only the places that can still win.
- **Threads** search on their own and exchange plans after a fixed number of iterations. With an iteration limit and no time limit, the same day, seed and thread count give the same plan.

Measure it on the yardstick days with 1 second, 1 thread, 2 seeds and 6 days at once:

```sh
cargo run --release -p scheduler-cli -- yardstick yardstick 1 1 2 6
```

Each line has the plan's cost and the best known one. The command fails when a plan breaks a rule or costs less than a proven lower bound.

## Checks

Run these before every commit, from this folder:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

The tests hold the timing to three independent sources:

- `java_parity` replays the routes Java timed and requires the same cost, times, lunch and buffer use.
- `oracle` tries every departure and lunch minute on 20,000 short days.
- `yardstick` prices the best known plans, which other code found.

After an intended change to the Java timing, write the fixtures again from the repository root:

```sh
./mvnw -pl scheduler-service -am test -Dtest=EngineFixtureTest -Dsurefire.failIfNoSpecifiedTests=false -Dengine.fixtures=write
```

Add `-Dengine.fixtures.count=<routes>` and `-Dengine.fixtures.file=<absolute path>` to write a larger set elsewhere, and name that file in `ENGINE_FIXTURES` to replay it with `cargo test --test java_parity`.
