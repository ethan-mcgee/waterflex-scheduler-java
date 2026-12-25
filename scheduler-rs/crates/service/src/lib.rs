//! The scheduler's public API on the Rust engine.
//!
//! - [`json`] reads documents strictly and writes them in one canonical form, with [`decimal`] and [`time`] for the
//!   values that JSON has no type for.
//! - [`facts`], [`request`] and [`answer`] are the records of the contract, `docs/api/openapi-v1.yaml`.
//! - [`draft`] turns a request into the engine's day and a plan into the answer, and [`calculate`] runs the engine.

pub mod answer;
pub mod calculate;
pub mod decimal;
pub mod draft;
pub mod facts;
pub mod json;
pub mod request;
pub mod time;
