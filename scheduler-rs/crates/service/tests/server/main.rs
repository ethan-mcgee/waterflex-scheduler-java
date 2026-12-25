//! The scheduler as its hosts see it: over HTTP, with a real database and with stubs of the services beside it.
//!
//! The tests need a Postgres in which they may create databases and roles, at `SCHEDULER_TEST_DATABASE_URL` or else at
//! `postgresql://postgres:test@localhost:55432/postgres`:
//!
//! ```sh
//! docker run --rm -d --name rust-scheduler-test-db -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:16
//! cargo test --workspace -- --include-ignored
//! ```

mod calls;
mod commits;
#[path = "../common/mod.rs"]
mod common;
mod host;
mod offers;
mod office;
mod program;
mod queue;
mod replica;
mod routes;
mod slots;
mod upkeep;
