//! What a service does with a day: look for a better plan than the one it has and decide by the policy whether to take
//! it, or plan it again after a technician got time off.
//!
//! The policy takes a plan without overtime that improves on the day's own, in this order: less overtime, less
//! late-arrival buffer, more fairness, less cost. A cheaper plan that is less fair is refused as long as the day's own
//! plan costs no more than the fairness budget allows.

use crate::checker::{Plan, check};
use crate::day::{Day, Refused, Span};
use crate::diagnosis::{Broken, diagnose};
use crate::fairness::{Fair, Share, busiest, fair};
use crate::problem::Problem;
use crate::replan::with_absence;
use crate::search::{Found, Limits, Tuning, search};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

/// How much to search. A repair is one search with the limits of both phases together.
#[derive(Debug, Clone, Copy, Default)]
pub struct Effort {
    /// For the cheapest plan. The time it leaves unused goes to the fairness phase.
    pub cost: Limits,
    /// For the fairest plan within the budget; `None` leaves that phase out.
    pub fairness: Option<Limits>,
    /// How the search moves.
    pub tuning: Tuning,
}

/// Why the answer is what it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// The new plan has less overtime, and none.
    LessOvertime,
    /// The new plan uses less late-arrival buffer.
    LessBuffer,
    /// The new plan's busiest technician is less busy.
    Fairer,
    /// The new plan costs less and is as fair.
    Cheaper,
    /// No plan without overtime was found.
    NeedsOvertime,
    /// The cheaper plan is less fair than the day's own, which is within the fairness budget.
    LessFair,
    /// Nothing better was found.
    NoBetter,
    /// The repair serves every visit without overtime.
    Repaired,
    /// No plan with the time off that serves every visit without overtime was found.
    NotRepaired,
}

impl Reason {
    /// Whether the new plan is taken.
    #[must_use]
    pub fn accepted(self) -> bool {
        match self {
            Self::LessOvertime | Self::LessBuffer | Self::Fairer | Self::Cheaper | Self::Repaired => true,
            Self::NeedsOvertime | Self::LessFair | Self::NoBetter | Self::NotRepaired => false,
        }
    }
}

/// What became of a day.
#[derive(Debug, Clone)]
pub struct Answer {
    /// The new plan when it is taken, the day's own otherwise.
    pub plan: Plan,
    /// Why.
    pub reason: Reason,
    /// The least cents that a plan can cost which serves every visit and uses no more overtime and late-arrival buffer
    /// than this one. `None` when that was not worked out in the time.
    pub bound: Option<i64>,
    /// The cheapest plan found.
    pub cheapest: Found,
    /// The fairness phase's result, when it had something to do.
    pub fair: Option<Fair>,
}

/// The day's own plan with every time written out.
///
/// # Errors
/// When a route does not hold: what every route breaks, in the technicians' order.
pub fn current(day: &Day, problem: &Problem) -> Result<Plan, Vec<Broken>> {
    let broken: Vec<Broken> = (0..day.technicians.len()).map(|index| diagnose(day, problem, index)).collect();
    let routes = day.technicians.iter().map(|technician| technician.route.as_slice());
    if broken.iter().all(Broken::holds) { Plan::new(problem, routes).ok_or(broken) } else { Err(broken) }
}

/// Looks for a better plan than the day's own, which must serve every visit. `ceiling` tells how many cents a fairer plan
/// may cost when the cheapest one costs this many.
///
/// # Errors
/// When the day's own plan leaves out visits, the search has no limit, or the answer breaks a rule, which would be a
/// mistake in the engine.
pub fn improve(
    day: &Day,
    problem: &Problem,
    own: &Plan,
    ceiling: impl Fn(i64) -> i64,
    effort: &Effort,
    cancel: &AtomicBool,
) -> Result<Answer, Refused> {
    if !own.unassigned.is_empty() {
        return Err(Refused("the day's own plan leaves out visits".into()));
    }
    let began = Instant::now();
    let cheapest = search(day, problem, effort.cost, effort.tuning, cancel)?;
    let reference = timed(&cheapest, problem)?;
    let most = ceiling(reference.cost_cents);
    let spare = effort.cost.time.map(|time| time.saturating_sub(began.elapsed()));
    let fair = match effort.fairness {
        Some(limits) => {
            let limits = Limits { time: limits.time.map(|time| time + spare.unwrap_or_default()), ..limits };
            fair(day, problem, &cheapest, most, limits, effort.tuning, cancel)?
        }
        None => None,
    };
    let candidate = fair.as_ref().map_or(Ok(reference.clone()), |fair| timed(&fair.found, problem))?;
    let reason = judge(problem, own, &candidate, most);
    let plan = if reason.accepted() { candidate } else { own.clone() };
    // The bound is about the plans that use no more than the cheapest one.
    let covered =
        plan.overtime_minutes <= reference.overtime_minutes && plan.buffer_seconds <= reference.buffer_seconds;
    let bound = cheapest.bound.filter(|_| covered && plan.unassigned.is_empty());
    checked(day, &plan)?;
    Ok(Answer { plan, reason, bound, cheapest, fair })
}

/// Plans the day again with more time off for one technician. `own` is the day's own plan, without it.
///
/// # Errors
/// As for [`improve`], and when the day has no such technician.
pub fn repair(
    day: &Day,
    own: &Plan,
    technician: usize,
    off: Span,
    effort: &Effort,
    cancel: &AtomicBool,
) -> Result<Answer, Refused> {
    let changed = with_absence(day, technician, off)?;
    let problem = Problem::new(&changed)?;
    let more = effort.fairness.unwrap_or_default();
    let both = Limits {
        time: effort.cost.time.into_iter().chain(more.time).reduce(|one, two| one + two),
        iterations: effort.cost.iterations.into_iter().chain(more.iterations).reduce(|one, two| one + two),
        unimproved: None,
        complete: true,
        ..effort.cost
    };
    let cheapest = search(&changed, &problem, both, effort.tuning, cancel)?;
    let found = timed(&cheapest, &problem)?;
    if found.unassigned.is_empty() && found.overtime_minutes == 0 {
        checked(&changed, &found)?;
        return Ok(Answer { plan: found, reason: Reason::Repaired, bound: cheapest.bound, cheapest, fair: None });
    }
    checked(day, own)?;
    Ok(Answer { plan: own.clone(), reason: Reason::NotRepaired, bound: None, cheapest, fair: None })
}

fn timed(found: &Found, problem: &Problem) -> Result<Plan, Refused> {
    found.plan(problem).ok_or_else(|| Refused("the search returned a route without a timing".into()))
}

fn checked(day: &Day, plan: &Plan) -> Result<(), Refused> {
    check(day, plan).map_err(|broken| Refused(format!("the answer breaks a rule: {}", broken.join("; "))))
}

/// What the policy says of this plan, which costs at most `ceiling` and uses no more than the day's own unless that has
/// more overtime.
fn judge(problem: &Problem, own: &Plan, candidate: &Plan, ceiling: i64) -> Reason {
    let share = |plan: &Plan| -> Option<Share> { busiest(problem, &plan.order()) };
    let (before, after) = (share(own), share(candidate));
    if candidate.overtime_minutes > 0 {
        Reason::NeedsOvertime
    } else if own.overtime_minutes > 0 {
        Reason::LessOvertime
    } else if candidate.buffer_seconds < own.buffer_seconds {
        Reason::LessBuffer
    } else if own.cost_cents <= ceiling && after > before {
        Reason::LessFair
    } else if after < before {
        Reason::Fairer
    } else if candidate.cost_cents < own.cost_cents {
        Reason::Cheaper
    } else {
        Reason::NoBetter
    }
}
