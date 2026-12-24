//! The objective: one integer for a whole plan, smaller is better.
//!
//! A plan is worth its exact operating cost, plus a weight for each second of late-arrival buffer it uses, plus a weight
//! for each overtime minute, plus a prize for each visit it leaves out. [`Weights`] derives the weights from upper bounds
//! on the day, so no saving in cost is ever worth a second of buffer, no saving in buffer a minute of overtime, and
//! nothing a visit left out.

use crate::day::{Rates, Refused};

/// With rates in units of 1e-4 dollars, a cost is `(labor * 83820 + mileage * meters * 3125) / 502920000` cents: the
/// least whole-number form of minutes over 60 and meters over 1609.344.
const LABOR: i64 = 83_820;
const MILEAGE: i64 = 3_125;
/// The numerators in one cent.
pub const NUMERATORS_PER_CENT: i64 = 502_920_000;

/// The exact cost of these resources, in [`NUMERATORS_PER_CENT`]ths of a cent.
#[must_use]
pub fn numerator(rates: &Rates, paid: i64, overtime: i64, meters: i64) -> i64 {
    let labor = rates.regular_hourly * (paid - overtime) + rates.overtime_hourly * overtime;
    labor * LABOR + rates.mileage_per_mile * meters * MILEAGE
}

/// Whole cents, rounded half up. Only a whole plan's cost is rounded, once.
#[must_use]
pub fn cents(numerator: i64) -> i64 {
    let (whole, rest) = (numerator.div_euclid(NUMERATORS_PER_CENT), numerator.rem_euclid(NUMERATORS_PER_CENT));
    whole + i64::from(2 * rest >= NUMERATORS_PER_CENT)
}

/// What each second of buffer, minute of overtime and visit left out adds to a plan's value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Weights {
    /// For each second of late-arrival buffer.
    pub buffer: i128,
    /// For each minute of overtime.
    pub overtime: i128,
    /// For each visit left out.
    pub unassigned: i128,
}

/// The most a plan of this day can cost and use.
#[derive(Debug, Clone, Copy)]
pub struct Bounds {
    /// Cost, as a numerator.
    pub cost: i128,
    /// Seconds of late-arrival buffer.
    pub buffer: i128,
    /// Minutes of overtime.
    pub overtime: i128,
    /// Visits.
    pub visits: i128,
}

impl Weights {
    /// The least weights that keep each part above everything below it.
    ///
    /// # Errors
    /// When the day is so large that a cost could leave an `i64` or a value an `i128`.
    pub fn new(bounds: Bounds) -> Result<Self, Refused> {
        let refused = || Refused("the day exceeds the cost model's range".into());
        if bounds.cost > i128::from(i64::MAX / 4) {
            return Err(refused());
        }
        let buffer = bounds.cost + 1;
        let overtime = (bounds.buffer + 1).checked_mul(buffer).ok_or_else(refused)?;
        let unassigned = (bounds.overtime + 1).checked_mul(overtime).ok_or_else(refused)?;
        // The value of a plan that leaves everything out still has room for the search's own penalties above it.
        unassigned.checked_mul((bounds.visits + 1) << 16).ok_or_else(refused)?;
        Ok(Self { buffer, overtime, unassigned })
    }

    /// The value of a route or plan with these resources and this cost.
    #[must_use]
    pub fn value(&self, overtime: i64, buffer: i64, cost: i64) -> i128 {
        self.overtime * i128::from(overtime) + self.buffer * i128::from(buffer) + i128::from(cost)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATES: Rates = Rates { regular_hourly: 300_000, overtime_hourly: 450_000, mileage_per_mile: 6_700 };

    #[test]
    fn prices_hours_and_miles_exactly() {
        assert_eq!(cents(numerator(&RATES, 60, 0, 0)), 3000);
        assert_eq!(cents(numerator(&RATES, 60, 60, 0)), 4500);
        // 1,609,344 meters are exactly 1,000 miles.
        assert_eq!(numerator(&RATES, 0, 0, 1_609_344), 67_000 * NUMERATORS_PER_CENT);
    }

    #[test]
    fn rounds_half_a_cent_up() {
        assert_eq!(cents(NUMERATORS_PER_CENT / 2 - 1), 0);
        assert_eq!(cents(NUMERATORS_PER_CENT / 2), 1);
    }

    #[test]
    fn no_saving_below_is_worth_one_unit_above() {
        let bounds = Bounds { cost: 1_000_000, buffer: 7_200, overtime: 90, visits: 40 };
        let weights = Weights::new(bounds).expect("a small day");
        assert!(weights.value(0, 1, 0) > weights.value(0, 0, 1_000_000));
        assert!(weights.value(1, 0, 0) > weights.value(0, 7_200, 1_000_000));
        assert!(weights.unassigned > weights.value(90, 7_200, 1_000_000));
    }

    #[test]
    fn refuses_a_day_whose_cost_leaves_the_range() {
        assert!(Weights::new(Bounds { cost: i128::from(i64::MAX), buffer: 0, overtime: 0, visits: 1 }).is_err());
    }
}
