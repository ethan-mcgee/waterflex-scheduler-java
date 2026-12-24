# Rust engine

The engine that will plan technician days in place of Timefold, and the workspace for the service that will replace the Java scheduler. No service runs it yet. The policy it implements is in [docs/scheduler-policy.md](../docs/scheduler-policy.md), "Planned policy for the Rust scheduler".

## Layout

- **`crates/engine/`:** The library, with no I/O:
  - `day.rs`: the versioned JSON form of a day and its validation.
  - `problem.rs`: a day as the search reads it, with working intervals and leg tables.
  - `cost.rs`: the exact cost and the one weighted number that ranks plans.
  - `timing.rs`: the cheapest timing of one technician's route.
  - `segment.rs`: a constant-time lower bound that rejects most moves that cannot hold.
  - `checker.rs`: an independent check of a finished plan. The check reads the day as given and calls nothing from the timing or the derived tables.
- **`crates/cli/`:** `scheduler-cli`, which runs the engine on day files.
- **`fixtures/`:** Routes timed by the Java scheduler. `EngineFixtureTest` in `scheduler-service` keeps them equal to what Java says.
- **`yardstick/`:** 50 made-up days from the algorithm review of 2026-12-24, with the best known plan of each and a proven lower bound on its cost (`best.json`). 43 of the plans are proven best.

## The day format

Version 1 is defined by `crates/engine/src/day.rs`. Times are whole seconds after an origin the writer chooses, legs are `[minutes, meters]` with the travel buffer included, and rates are in units of 0.0001 dollars. A field that may be null must still be written: a day that leaves out a technician's `lunch` is refused, not read as a day without lunch.

These fields are reserved and refused by name until the engine supports them:

- `availableFrom` of a technician, for replanning a day in progress
- `capacity` of a technician and `load` of a visit, for parts
- `prize` of a visit, for optional jobs
- `startsWith` of a visit, for jobs that need two technicians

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
