//! Booking: arrival windows for a new job, each held for its customer until they choose one.
//!
//! - [`offers`] are the windows that a search finds, in two passes over the dates of its request.
//! - [`choice`] is what becomes of the offers: the customer chooses one, or the host gives all of them back.
//! - [`confirm`] turns the chosen one into an appointment.
//! - [`state`] is what the scheduler keeps of each date, which is more than the host has: the held slots, and the
//!   appointments that were moved to make room for them.
//! - [`reconcile`] brings that together with the host's routes, which may have changed since.

pub mod choice;
pub mod confirm;
pub mod offers;
mod passes;
pub mod reconcile;
mod search;
pub mod state;
mod turns;

pub(crate) use turns::{Turn, Turns};

use std::time::Duration;

/// How many minutes a slot is held.
const HOLD: i64 = 10;
/// How often a call begins, at the most, when other bookings change its dates before it is done. Each time one of them was
/// stored, so all that come at the same moment are through after as many rounds as there are of them.
const ATTEMPTS: usize = 20;
/// How much longer than the call may take its claim lasts.
const LEASE: Duration = Duration::from_secs(10);
