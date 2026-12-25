//! The scheduler's public API on the Rust engine.
//!
//! - [`json`] reads documents strictly and writes them in one canonical form, with [`decimal`] and [`time`] for the
//!   values that JSON has no type for.
//! - [`facts`], [`request`] and [`answer`] are the records of the contract, `docs/api/openapi-v1.yaml`.
//! - [`draft`] turns the facts of a date into the engine's day and routes into the answer, and [`calculate`] runs the
//!   engine.
//! - [`roads`] and [`places`] find what a request does not say, over [`http`]: roads and coordinates. [`street`] compares
//!   the names of streets.
//! - [`store`] is the database, which the Java scheduler uses at the same time.
//! - [`scheduler`] holds all of it together for [`proposals`], which takes a request from its body to its answer, with
//!   [`admission`] deciding how many are worked out at once. [`queue`] does the same for requests that nobody waits for,
//!   and [`upkeep`] deletes what is old.
//! - [`commit`] gives a host the routes of a proposal to write.
//! - [`booking`] finds arrival windows for a new job and holds them for its customer.
//! - [`evaluate`], [`geometry`] and [`insert`] tell a host about routes that it already has: whether they hold and what they
//!   cost, where they lead, and where another job would fit in.
//! - [`api`] and [`health`] are what is called from outside. [`settings`], [`log`] and [`metrics`] are for the operator,
//!   and [`context`] tells the latter two what each task works on.

pub mod admission;
pub mod answer;
pub mod api;
pub mod booking;
pub mod calculate;
pub mod commit;
pub mod context;
pub mod decimal;
pub mod draft;
pub mod evaluate;
pub mod facts;
pub mod geometry;
pub mod health;
pub mod http;
pub mod insert;
pub mod json;
pub mod log;
pub mod metrics;
pub mod places;
pub mod proposals;
pub mod queue;
mod refused;
pub mod request;
pub mod roads;
pub mod scheduler;
pub mod settings;
pub mod store;
pub mod street;
pub mod time;
pub mod upkeep;
