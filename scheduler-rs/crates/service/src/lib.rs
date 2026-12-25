//! The scheduler's public API on the Rust engine.
//!
//! - [`json`] reads documents strictly and writes them in one canonical form, with [`decimal`] and [`time`] for the
//!   values that JSON has no type for.
//! - [`facts`], [`request`] and [`answer`] are the records of the contract, `docs/api/openapi-v1.yaml`.
//! - [`draft`] turns a request into the engine's day and a plan into the answer, and [`calculate`] runs the engine.
//! - [`roads`] and [`places`] find what a request does not say, over [`http`]: roads and coordinates. [`street`] compares
//!   the names of streets.
//! - [`store`] is the database, which the Java scheduler uses at the same time.
//! - [`scheduler`] holds all of it together for [`proposals`], which takes a request from its body to its answer, with
//!   [`admission`] deciding how many are worked out at once.
//! - [`api`] and [`health`] are what is called from outside. [`settings`] and [`log`] are for the operator.

pub mod admission;
pub mod answer;
pub mod api;
pub mod calculate;
pub mod decimal;
pub mod draft;
pub mod facts;
pub mod health;
pub mod http;
pub mod json;
pub mod log;
pub mod places;
pub mod proposals;
pub mod request;
pub mod roads;
pub mod scheduler;
pub mod settings;
pub mod store;
pub mod street;
pub mod time;
