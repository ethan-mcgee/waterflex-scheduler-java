//! Booking: arrival windows for a new job, each held for its customer until they choose one.
//!
//! - [`offers`] are the windows that a search finds.
//! - [`state`] is what the scheduler keeps of each date, which is more than the host has: the held slots, and the
//!   appointments that were moved to make room for them.
//! - [`reconcile`] brings that together with the host's routes, which may have changed since.

pub mod offers;
pub mod reconcile;
pub mod state;
