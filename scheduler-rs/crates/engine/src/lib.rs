//! The scheduling engine: a day's facts ([`day`]), the tables derived from them ([`problem`]), one integer objective
//! ([`cost`]), exact route timing ([`timing`]), a constant-time bound that rejects hopeless routes ([`segment`]), the
//! daily search ([`search`]), the fairness phase ([`fairness`]), changes to a day already planned ([`replan`]), an
//! explanation of routes that do not hold ([`diagnosis`]) and an independent check of finished plans ([`checker`]). What
//! a service calls is [`daily`] for a whole day, [`booking`] for the windows a new job can be offered and [`evaluate`] for
//! one route as it is. The engine does no I/O.
//!
//! The rules are those of `docs/scheduler-policy.md`. Times are whole seconds after the day's origin.

#[cfg(test)]
extern crate self as engine;
#[cfg(test)]
#[path = "../tests/common/mod.rs"]
mod common;

pub mod booking;
pub mod checker;
pub mod cost;
pub mod daily;
pub mod day;
pub mod diagnosis;
pub mod evaluate;
pub mod fairness;
mod generate;
mod interrupt;
mod plan;
mod pricing;
pub mod problem;
mod random;
pub mod replan;
pub mod search;
pub mod segment;
pub mod timing;
