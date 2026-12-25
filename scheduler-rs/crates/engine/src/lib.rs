//! The scheduling engine: a day's facts ([`day`]), the tables derived from them ([`problem`]), one integer objective
//! ([`cost`]), exact route timing ([`timing`]), a constant-time bound that rejects hopeless routes ([`segment`]), the
//! daily search ([`search`]) and an independent check of finished plans ([`checker`]). It does no I/O.
//!
//! The rules are those of `docs/scheduler-policy.md`. Times are whole seconds after the day's origin.

pub mod checker;
pub mod cost;
pub mod day;
mod plan;
pub mod problem;
mod random;
pub mod search;
pub mod segment;
pub mod timing;
