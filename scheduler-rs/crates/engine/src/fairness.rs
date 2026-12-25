//! The fairness phase: among the plans that cost little more than the cheapest one, the plan whose busiest technician is
//! least busy, and of those the cheapest.
//!
//! How busy a technician is, is their paid minutes over their regular capacity. That nobody is busier than some share is
//! the same as a lower paid limit for each technician, so the question whether a fairer plan exists is a search for cost
//! under lower limits, and the bound on cost can prove that there is none. The phase halves the range between what is
//! impossible and what it has, then spends the rest of its time on the cost.
//!
//! A lower limit can make a route take a timing with fewer paid minutes that costs more or uses more buffer. The policy
//! times a route in one way only, whoever else is busy, so every plan found is judged again with its own timing. A proof
//! that no plan keeps the lower limits needs no second look: a route whose own timing keeps them has the same one there.

use crate::cost::{NUMERATORS_PER_CENT, cents};
use crate::day::{Day, Refused};
use crate::generate::Uses;
use crate::problem::Problem;
use crate::search::{Answer, Found, Limits, Question, Tuning, search_from, seek};
use crate::timing::solve;
use std::cmp::Ordering;
use std::sync::atomic::{self, AtomicBool};
use std::time::Instant;

/// Paid minutes of a regular capacity.
#[derive(Debug, Clone, Copy)]
pub struct Share {
    /// The technician's paid minutes.
    pub paid: i64,
    /// The regular minutes they could be paid for; more than 0.
    pub capacity: i64,
}

impl Share {
    /// The most paid minutes of this capacity that are a smaller share.
    fn below(self, capacity: i64) -> i64 {
        (self.paid * capacity - 1).div_euclid(self.capacity)
    }
}

impl PartialEq for Share {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}
impl Eq for Share {}
impl PartialOrd for Share {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Share {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.paid * other.capacity).cmp(&(other.paid * self.capacity))
    }
}

/// What the fairness phase found.
#[derive(Debug, Clone)]
pub struct Fair {
    /// The plan. Its bound is about the plans that are as fair.
    pub found: Found,
    /// How busy the busiest technician is.
    pub busiest: Share,
    /// No plan within the cost ceiling has a busiest technician who is less busy than this. It equals `busiest` when the
    /// plan is as fair as can be.
    pub least: Share,
}

/// How busy the busiest technician is that fairness counts, or `None` when it counts nobody.
#[must_use]
pub fn busiest(problem: &Problem, routes: &[Vec<usize>]) -> Option<Share> {
    let share = |(index, route): (usize, &Vec<usize>)| {
        let technician = &problem.technicians[index];
        let paid = solve(problem, index, route)?.paid;
        technician.counted.then_some(Share { paid, capacity: technician.capacity })
    };
    routes.iter().enumerate().filter_map(share).max()
}

/// The part of the time for finding out how fair a plan can be; the rest goes to its cost.
const ASKING: f64 = 0.6;
/// The part of the time for one question.
const TIMED: f64 = 0.1;
/// The part of the iterations for one question. It is smaller because the time of a question also has to do for a proof.
const COUNTED: f64 = 0.05;
/// Shares are halved as whole numbers of these.
const STEPS: i64 = 1_000_000;
/// The range that is not worth halving any more, less than a minute of a working day.
const CLOSE: i64 = STEPS / 500;

/// Looks for the fairest plan that costs at most `ceiling` cents and uses no more buffer than `reference`, the cost
/// search's result for the same day. It starts with the routes that search found.
///
/// Returns `None` when there is nothing to do: the reference leaves out visits or has overtime, which no plan of this
/// phase may do, or it costs more than the ceiling, or fairness counts nobody.
///
/// # Errors
/// When no limit is given.
pub fn fair(
    day: &Day,
    problem: &Problem,
    reference: &Found,
    ceiling: i64,
    limits: Limits,
    tuning: Tuning,
    cancel: &AtomicBool,
) -> Result<Option<Fair>, Refused> {
    limits.check()?;
    let began = Instant::now();
    let uses = |routes: &[Vec<usize>]| Uses::of(problem, routes.iter().map(Vec::as_slice));
    let Some((before, mut busy)) = uses(&reference.routes).zip(busiest(problem, &reference.routes)) else {
        return Ok(None);
    };
    if before.absent > 0 || before.overtime > 0 || cents(before.cost) > ceiling {
        return Ok(None);
    }
    // The dearest numerator that still rounds to the ceiling. No plan costs as much as a second of buffer is worth.
    let dearest = i64::try_from(problem.weights.buffer).unwrap_or(i64::MAX);
    let most = ceiling.saturating_mul(NUMERATORS_PER_CENT).saturating_add(NUMERATORS_PER_CENT / 2 - 1);
    let wanted = Uses { cost: most.min(dearest), ..before };
    // How busy the busiest technician of a plan is, when the plan is one this phase may return.
    let judged = |routes: &[Vec<usize>]| {
        let allowed = uses(routes).is_some_and(|uses| uses.within(&wanted) && uses.cost <= wanted.cost);
        busiest(problem, routes).filter(|_| allowed)
    };
    let (mut best, mut pool) = (reference.routes.clone(), reference.pool.clone());
    let mut least = average(problem);
    // The highest share that is known to be too low, or that no plan was found for.
    let mut low = STEPS * least.paid / least.capacity - 1;
    let (mut counted, mut asked, mut proofs) = (0.0, 0, true);
    loop {
        let spent = limits.time.map_or(counted, |time| began.elapsed().as_secs_f64() / time.as_secs_f64());
        if busy <= least || spent >= ASKING || cancel.load(atomic::Ordering::Relaxed) {
            break;
        }
        // Halfway to what this plan has, and once that is close, anything that is fairer at all.
        let high = STEPS * busy.paid / busy.capacity;
        let halfway = (high - low > CLOSE).then_some(low + (high - low) / 2);
        let limited = with_limits(problem, |capacity| match halfway {
            Some(share) => share * capacity / STEPS,
            None => busy.below(capacity),
        });
        // The last question is the one whose answer proves the plan fairest, so it gets all the time left for asking.
        let one = if limits.time.is_some() { TIMED } else { COUNTED };
        let part = if halfway.is_some() { one } else { one.max(ASKING - spent) };
        let question = Question {
            wanted,
            limits: Limits {
                time: limits.time.map(|time| time.mul_f64(part)),
                iterations: limits.iterations.map(|most| (most as f64 * part) as u64),
                seed: limits.seed.wrapping_add(asked),
                ..limits
            },
            // After a proof that was not finished the next one is more likely not to be, until one is.
            thorough: proofs || halfway.is_none(),
        };
        (counted, asked) = (counted + part, asked + 1);
        match seek(&starting_from(day, &best), &limited, &question, tuning, cancel, &mut pool) {
            Answer::Plan(routes) => {
                if let Some(now) = judged(&routes).filter(|now| *now < busy) {
                    (busy, best) = (now, routes);
                    continue;
                }
            }
            Answer::None => (least, proofs) = (least.max(over(problem, &limited).unwrap_or(least)), true),
            Answer::Unknown => proofs = false,
        }
        match halfway {
            Some(share) => low = share,
            None => break,
        }
    }
    // The cheapest plan that is as fair.
    let limited = with_limits(problem, |capacity| busy.paid * capacity / busy.capacity);
    let rest = Limits {
        time: limits.time.map(|time| time.saturating_sub(began.elapsed())),
        iterations: limits.iterations.map(|most| (most as f64 * (1.0 - ASKING)) as u64),
        ..limits
    };
    let mut found = search_from(&starting_from(day, &best), &limited, rest, tuning, cancel, pool)?;
    // The search timed and valued its plan under the lower limits.
    let rank = |routes: &[Vec<usize>]| judged(routes).zip(value(problem, routes));
    if rank(&found.routes).is_none() || rank(&found.routes) > rank(&best) {
        found = Found { routes: best, unassigned: Vec::new(), bound: None, ..found };
    }
    found.value = value(problem, &found.routes).unwrap_or(found.value);
    let busiest = busiest(problem, &found.routes).unwrap_or(busy);
    Ok(Some(Fair { found, busiest, least }))
}

/// The day with these routes as the ones planned now.
fn starting_from(day: &Day, routes: &[Vec<usize>]) -> Day {
    let mut day = day.clone();
    for (technician, route) in day.technicians.iter_mut().zip(routes) {
        technician.route.clone_from(route);
    }
    day
}

/// The day with lower paid limits for everyone fairness counts.
fn with_limits(problem: &Problem, limit: impl Fn(i64) -> i64) -> Problem {
    let mut limited = problem.clone();
    for technician in limited.technicians.iter_mut().filter(|technician| technician.counted) {
        technician.max_paid = technician.max_paid.min(limit(technician.capacity));
    }
    limited
}

/// The share of all the jobs in everyone's capacity. Somebody has to be this busy.
fn average(problem: &Problem) -> Share {
    let paid = problem.visits.iter().map(|visit| visit.seconds / 60).sum();
    let capacity = problem.technicians.iter().filter(|who| who.counted).map(|who| who.capacity).sum();
    Share { paid, capacity }
}

/// How busy the busiest technician is at least when no plan keeps these limits: someone is over theirs, by a minute or
/// more.
fn over(problem: &Problem, limited: &Problem) -> Option<Share> {
    let technicians = problem.technicians.iter().zip(&limited.technicians).filter(|(own, _)| own.counted);
    technicians.map(|(own, limited)| Share { paid: limited.max_paid + 1, capacity: own.capacity }).min()
}

/// What a plan that serves every visit is worth, with each route's own timing.
fn value(problem: &Problem, routes: &[Vec<usize>]) -> Option<i128> {
    routes.iter().enumerate().map(|(index, route)| Some(solve(problem, index, route)?.value)).sum()
}
