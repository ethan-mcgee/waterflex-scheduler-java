//! What the engine derives from a day once: working intervals, buffer deadlines, flat leg tables, who may do what, and
//! the objective's weights.

use crate::cost::{Bounds, Weights, numerator};
use crate::day::{ArrivalBuffer, Day, Leg, LunchOrder, Rates, Refused};

/// A stretch a technician may work without interruption, as seconds after the day's origin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Block {
    /// The earliest departure.
    pub start: i64,
    /// The latest return.
    pub end: i64,
}

/// A technician's lunch as the timing reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lunch {
    /// The earliest start.
    pub earliest: i64,
    /// The latest start.
    pub latest: i64,
    /// Its length in seconds.
    pub seconds: i64,
    /// The one working interval that holds the whole lunch window.
    pub block: usize,
    /// Its side of the drive.
    pub order: LunchOrder,
}

/// A technician's day, derived.
#[derive(Debug, Clone)]
pub struct Technician {
    /// The working intervals up to the overtime limit, in order, without time off.
    pub blocks: Vec<Block>,
    /// The end of the regular shift.
    pub shift_end: i64,
    /// The most paid minutes.
    pub max_paid: i64,
    /// The most overtime minutes.
    pub max_overtime: i64,
    /// The lunch, if the day has one.
    pub lunch: Option<Lunch>,
    /// Regular minutes this technician can be paid for: the shift less time off and lunch, at most the paid limit.
    pub capacity: i64,
    /// Whether fairness counts this technician: some capacity, and qualified for some of the day's work.
    pub counted: bool,
}

/// A visit, derived.
#[derive(Debug, Clone, Copy)]
pub struct Visit {
    /// The job's length in seconds.
    pub seconds: i64,
    /// The first second a technician may arrive.
    pub open: i64,
    /// The first second that is too late.
    pub close: i64,
    /// The first second that uses the late-arrival buffer; [`Visit::close`] without one.
    pub deadline: i64,
}

/// A leg table's mark for two places no road connects.
const MISSING: Leg = Leg { minutes: u32::MAX, meters: 0 };

/// One day, ready to be searched. Places are numbered with the technicians' start points first, then the visits.
#[derive(Debug, Clone)]
pub struct Problem {
    /// The technicians.
    pub technicians: Vec<Technician>,
    /// The visits.
    pub visits: Vec<Visit>,
    /// The cost rates.
    pub rates: Rates,
    /// The objective's weights.
    pub weights: Weights,
    /// Whether any visit has a late-arrival buffer.
    pub buffered: bool,
    onward: Vec<Leg>,
    homeward: Vec<Leg>,
    qualified: Vec<bool>,
}

impl Problem {
    /// Derives the tables of a valid day.
    ///
    /// # Errors
    /// When the day breaks the contract or its costs leave the range of exact arithmetic.
    pub fn new(day: &Day) -> Result<Self, Refused> {
        day.validate()?;
        let visits: Vec<Visit> = day.visits.iter().map(|visit| derive_visit(visit, day.arrival_buffer)).collect();
        let technicians = day
            .technicians
            .iter()
            .map(|technician| derive_technician(technician, day))
            .collect::<Result<Vec<_>, _>>()?;
        let flat = |rows: &[Vec<Option<Leg>>]| rows.iter().flatten().map(|leg| leg.unwrap_or(MISSING)).collect();
        let qualified = day
            .technicians
            .iter()
            .flat_map(|technician| day.visits.iter().map(|visit| technician.services.contains(&visit.service)))
            .collect();
        let weights = Weights::new(bounds(day, &technicians, &visits))?;
        Ok(Self {
            buffered: visits.iter().any(|visit| visit.deadline < visit.close),
            technicians,
            visits,
            rates: day.rates,
            weights,
            onward: flat(&day.onward),
            homeward: flat(&day.homeward),
            qualified,
        })
    }

    /// The same day with nothing left but its rules: every plan costs nothing and uses no buffer and no overtime. The same
    /// routes hold, because the working intervals already end where the overtime does. Whether some visits can be served
    /// at all is easier to ask of this one.
    pub(crate) fn only_rules(&self) -> Self {
        let mut free = Self {
            rates: Rates { regular_hourly: 0, overtime_hourly: 0, mileage_per_mile: 0 },
            buffered: false,
            ..self.clone()
        };
        free.visits.iter_mut().for_each(|visit| visit.deadline = visit.close);
        for technician in &mut free.technicians {
            technician.shift_end += std::mem::take(&mut technician.max_overtime) * 60;
        }
        free
    }

    /// Lets a technician arrive at this visit in one second only, none of it late-arrival buffer.
    pub fn hold(&mut self, visit: usize, start: i64) {
        let visit = &mut self.visits[visit];
        (visit.open, visit.close, visit.deadline) = (start, start + 1, start + 1);
    }

    /// Moves this visit's window to another start. Its length and its late-arrival buffer stay the same.
    pub(crate) fn promise(&mut self, visit: usize, start: i64) {
        let visit = &mut self.visits[visit];
        let later = start - visit.open;
        visit.open += later;
        visit.close += later;
        visit.deadline += later;
    }

    /// The place number of a visit.
    #[inline]
    #[must_use]
    pub fn place(&self, visit: usize) -> usize {
        self.technicians.len() + visit
    }

    /// The road from a place to a visit, if there is one. A technician's own number is their start point.
    #[inline]
    #[must_use]
    pub fn onward(&self, from: usize, visit: usize) -> Option<Leg> {
        let leg = self.onward[from * self.visits.len() + visit];
        (leg.minutes != MISSING.minutes).then_some(leg)
    }

    /// The road from a visit to a technician's end point, if there is one.
    #[inline]
    #[must_use]
    pub fn homeward(&self, visit: usize, technician: usize) -> Option<Leg> {
        let leg = self.homeward[visit * self.technicians.len() + technician];
        (leg.minutes != MISSING.minutes).then_some(leg)
    }

    /// Whether the technician may do the visit's service.
    #[inline]
    #[must_use]
    pub fn qualified(&self, technician: usize, visit: usize) -> bool {
        self.qualified[technician * self.visits.len() + visit]
    }
}

fn derive_visit(visit: &crate::day::Visit, buffer: Option<ArrivalBuffer>) -> Visit {
    let held = buffer.map_or(0, |rule| rule.minutes((visit.window.end - visit.window.start) / 60));
    Visit {
        seconds: visit.minutes * 60,
        open: visit.window.start,
        close: visit.window.end,
        deadline: visit.window.end - held * 60,
    }
}

/// The parts of `[start, end)` outside the time off.
fn working(start: i64, end: i64, absences: &[crate::day::Span]) -> Vec<Block> {
    let mut sorted = absences.to_vec();
    sorted.sort_by_key(|off| off.start);
    let mut blocks = Vec::new();
    let mut cursor = start;
    for off in sorted {
        blocks.push(Block { start: cursor, end: off.start.min(end) });
        cursor = cursor.max(off.end);
    }
    blocks.push(Block { start: cursor, end });
    blocks.retain(|block| block.start < block.end);
    blocks
}

/// The minutes of the shift without the time off and the lunch, unless the day gives them.
pub(crate) fn regular_minutes(technician: &crate::day::Technician) -> i64 {
    technician.regular_minutes.unwrap_or_else(|| {
        let blocks = working(technician.shift.start, technician.shift.end, &technician.absences);
        let working: i64 = blocks.iter().map(|block| (block.end - block.start) / 60).sum();
        working - technician.lunch.map_or(0, |rule| rule.minutes)
    })
}

/// The minutes a technician has for regular work: those of the shift without the time off and the lunch, and at most the
/// paid limit. Fairness compares paid minutes with these.
#[must_use]
pub fn capacity(technician: &crate::day::Technician) -> i64 {
    regular_minutes(technician).min(technician.max_paid_minutes)
}

fn derive_technician(technician: &crate::day::Technician, day: &Day) -> Result<Technician, Refused> {
    let shift = technician.shift;
    let blocks = working(shift.start, shift.end + technician.max_overtime_minutes * 60, &technician.absences);
    let lunch = match technician.lunch {
        None => None,
        Some(rule) => {
            let holds = |block: &Block| block.start <= rule.window.start && rule.window.end <= block.end;
            let block = blocks.iter().position(holds).ok_or_else(|| {
                Refused(format!("technician {}: the lunch window must lie inside one working interval", technician.id))
            })?;
            Some(Lunch {
                earliest: rule.window.start,
                latest: rule.window.end - rule.minutes * 60,
                seconds: rule.minutes * 60,
                block,
                order: rule.order,
            })
        }
    };
    let capacity = capacity(technician);
    let serves = day.visits.iter().any(|visit| technician.services.contains(&visit.service));
    Ok(Technician {
        blocks,
        shift_end: shift.end,
        max_paid: technician.max_paid_minutes,
        max_overtime: technician.max_overtime_minutes,
        lunch,
        capacity,
        counted: capacity > 0 && serves,
    })
}

/// Upper bounds over every plan that serves each visit at most once, whether or not it keeps the paid limits.
fn bounds(day: &Day, technicians: &[Technician], visits: &[Visit]) -> Bounds {
    let longest = |legs: &mut dyn Iterator<Item = &Option<Leg>>| -> i128 {
        legs.flatten().map(|leg| i128::from(leg.meters)).max().unwrap_or(0)
    };
    let (starts, between) = day.onward.split_at(day.technicians.len());
    // Each working interval has at most one road out, and each visit one road on or back.
    let out: i128 =
        starts.iter().zip(technicians).map(|(row, tech)| longest(&mut row.iter()) * tech.blocks.len() as i128).sum();
    let on: i128 =
        between.iter().zip(&day.homeward).map(|(row, back)| longest(&mut row.iter().chain(back.iter()))).sum();
    let minutes: i128 =
        technicians.iter().flat_map(|tech| &tech.blocks).map(|block| i128::from((block.end - block.start) / 60)).sum();
    let hourly = day.rates.regular_hourly.max(day.rates.overtime_hourly);
    let unit = |paid, meters| {
        let rates = Rates { regular_hourly: hourly, overtime_hourly: hourly, ..day.rates };
        i128::from(numerator(&rates, paid, 0, meters))
    };
    Bounds {
        cost: unit(1, 0) * minutes + unit(0, 1) * (out + on),
        buffer: visits.iter().map(|visit| i128::from(visit.close - visit.deadline)).sum(),
        overtime: technicians.iter().map(|tech| i128::from(tech.max_overtime)).sum(),
        visits: visits.len() as i128,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::day::Span;

    fn blocks(absences: &[(i64, i64)]) -> Vec<(i64, i64)> {
        let absences: Vec<Span> = absences.iter().map(|&span| span.into()).collect();
        working(100, 200, &absences).iter().map(|block| (block.start, block.end)).collect()
    }

    #[test]
    fn working_intervals_are_the_shift_without_the_time_off() {
        assert_eq!(blocks(&[]), [(100, 200)]);
        assert_eq!(blocks(&[(150, 160), (120, 130)]), [(100, 120), (130, 150), (160, 200)]);
        assert_eq!(blocks(&[(120, 170), (130, 140)]), [(100, 120), (170, 200)], "time off inside other time off");
        assert_eq!(blocks(&[(120, 150), (150, 160)]), [(100, 120), (160, 200)], "time off that follows on");
        assert_eq!(blocks(&[(50, 110), (190, 300)]), [(110, 190)], "time off over the shift's ends");
        assert_eq!(blocks(&[(50, 300)]), []);
    }
}
