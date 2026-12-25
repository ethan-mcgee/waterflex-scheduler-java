//! Runs the engine on a request's day and puts what it finds into the contract's words.

use crate::answer::{Decision, ErrorCode, Problem, Proposal};
use crate::draft::Draft;
use crate::facts::{Policy, TechnicianDay};
use crate::request::Request;
use crate::time::{Date, Instant, Zone};
use engine::checker::Plan;
use engine::daily::{Effort, Reason, current, improve, repair};
use engine::day::{Day, Refused};
use engine::diagnosis::Broken;
use engine::problem::Problem as Tables;
use engine::replan::with_absence;
use engine::search::{Limits, Tuning};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

/// Why nothing was worked out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failed {
    /// The facts do not allow it. The same request would fail the same way again.
    Facts(Problem),
    /// The scheduler itself is at fault, and this is what it says.
    Broken(String),
}

/// Whether the routes of this date can no longer change: they are frozen from 6 a.m. in the metro's time zone.
#[must_use]
pub fn frozen(date: Date, zone: &Zone, now: Instant) -> Option<Problem> {
    let late = zone.hour(date, 6).is_some_and(|cutoff| now >= cutoff);
    late.then(|| {
        Problem::new(ErrorCode::IncompleteFacts, format!("Routes for {date} are frozen from 6 a.m. local time"))
    })
}

/// The search that a client asked for, with this many threads.
#[must_use]
pub fn effort(policy: &Policy, threads: usize) -> Effort {
    let time = |seconds: i64| Duration::from_secs(seconds.unsigned_abs());
    let unimproved = policy.unimproved_search_seconds.map(time);
    let limits = |seconds| Limits { time: Some(time(seconds)), unimproved, threads, ..Limits::default() };
    let fairness = policy.fairness_search_seconds;
    Effort {
        cost: limits(policy.cost_search_seconds),
        fairness: (fairness > 0).then(|| limits(fairness)),
        tuning: Tuning::default(),
    }
}

impl Failed {
    /// The engine does not take the day, or not this one.
    pub(crate) fn uncountable(refused: &Refused) -> Self {
        Self::Facts(Problem::new(ErrorCode::IncompleteFacts, format!("The day cannot be calculated: {refused}")))
    }
}

impl From<Refused> for Failed {
    /// The engine refuses what it has made itself.
    fn from(refused: Refused) -> Self {
        Self::Broken(refused.to_string())
    }
}

/// Works out the proposal of this ID for a request, whose day is `day` with its roads. A search that is cancelled ends
/// early with what it has, so the caller has to look at `cancel` again.
///
/// # Errors
/// When the facts do not allow a proposal, or the scheduler is broken.
pub fn calculate(
    request: &Request,
    draft: &Draft,
    day: &Day,
    id: String,
    effort: &Effort,
    cancel: &AtomicBool,
) -> Result<Proposal, Failed> {
    let absence = request.absence();
    let facts = |code, message| Failed::Facts(Problem::new(code, message));
    let off = match absence {
        None => None,
        Some(absence) => {
            let technician = draft.position(&absence.technician_id).ok_or_else(|| {
                let (who, date) = (&absence.technician_id, absence.service_date);
                let message = format!(
                    "Technician-day {who} on {date} could not be located (see skippedTechnicianDays in a daily proposal), so it cannot be repaired"
                );
                facts(ErrorCode::IncompleteFacts, message)
            })?;
            Some((technician, draft.off(&absence.window)))
        }
    };
    let nothing = |id, plan: &Plan| {
        let reason = if absence.is_none() { "No appointments to optimize" } else { "No appointments to repair" };
        Ok(draft.proposal(request, id, (Decision::NoImprovement, reason), (day, plan), None))
    };
    if draft.days().len() == 0 {
        return nothing(id, &Plan::default());
    }
    let tables = Tables::new(day).map_err(|refused| Failed::uncountable(&refused))?;
    let own = current(day, &tables)
        .map_err(|broken| facts(ErrorCode::CurrentRoutesInfeasible, infeasible(draft, &broken)))?;
    if draft.stops().is_empty() {
        return nothing(id, &own);
    }
    let answer = match off {
        None => {
            let budget = &request.snapshot.policy.fairness_budget;
            improve(day, &tables, &own, |cents| budget.raise(cents), effort, cancel)
        }
        Some((technician, off)) => repair(day, &own, technician, off, effort, cancel),
    };
    let answer = answer?;
    // Only the routes of a repair that was found are for the day with the new time off.
    let changed = off.filter(|_| answer.reason == Reason::Repaired);
    let changed = changed.map(|(technician, off)| with_absence(day, technician, off)).transpose()?;
    let day = changed.as_ref().unwrap_or(day);
    Ok(draft.proposal(request, id, verdict(answer.reason), (day, &answer.plan), answer.bound))
}

/// The decision and its reason: the policy's code, a colon and a sentence for a dispatcher.
fn verdict(reason: Reason) -> (Decision, &'static str) {
    let words = match reason {
        Reason::LessOvertime => "OVERTIME_REDUCTION: less overtime",
        Reason::LessBuffer => "BUFFER_IMPROVEMENT: fewer arrivals planned close to the end of their windows",
        Reason::Fairer => "FAIRNESS_IMPROVEMENT: work spread more evenly within the fairness budget",
        Reason::Cheaper => "COST_REDUCTION: lower fleet cost within policy",
        Reason::NeedsOvertime => "OVERTIME_PROHIBITED: the plan found would need overtime",
        Reason::LessFair => {
            "FAIRNESS_REGRESSION_WITHIN_ALLOWANCE: the cheaper plan found spreads work less evenly than today's routes, which are within the fairness budget"
        }
        Reason::NoBetter => "NO_POLICY_IMPROVEMENT: the current routes are already as good as any plan found",
        Reason::Repaired => "Repair feasible",
        Reason::NotRepaired => "Repair infeasible",
    };
    let decision = match reason {
        reason if reason.accepted() => Decision::Improved,
        // The policy judged a plan that holds.
        Reason::LessFair | Reason::NoBetter => Decision::RejectedByPolicy,
        _ => Decision::NoImprovement,
    };
    (decision, words)
}

/// Which rules a technician-day breaks and by how much, in words that go on after its name. An API day has no overtime, so
/// coming back after the end of the shift reads as work outside it.
pub(crate) fn breaks(day: &TechnicianDay, broken: &Broken) -> String {
    let minutes = |seconds: i64| (seconds + 59) / 60;
    let count = |number: usize, one: &str| format!("{number} {one}{}", if number == 1 { "" } else { "s" });
    let mut rules = Vec::new();
    if broken.roads > 0 {
        rules.push(format!("has {} with no road", count(broken.roads, "leg")));
    }
    if broken.unqualified > 0 {
        rules.push(format!("has {} it is not qualified for", count(broken.unqualified, "appointment")));
    }
    if broken.late > 0 {
        rules.push(format!("arrives {} min past the end of its arrival windows", minutes(broken.late)));
    }
    if broken.outside > 0 {
        rules.push(format!("works {} min outside its shift or during an absence", minutes(broken.outside)));
    }
    if broken.over > 0 {
        rules.push(format!("is {} min over its paid or overtime limit", broken.over));
    }
    if let Some(lunch) = day.lunch.filter(|_| broken.lunch > 0) {
        rules.push(format!(
            "has no room for its {} min lunch between {} and {} (it would end {} min late)",
            lunch.duration_minutes,
            lunch.earliest_start,
            lunch.latest_end,
            minutes(broken.lunch)
        ));
    }
    rules.join(", ")
}

/// Why the current routes do not hold.
fn infeasible(draft: &Draft, broken: &[Broken]) -> String {
    let broken = draft.days().zip(broken).filter(|(_, broken)| !broken.holds());
    let days =
        broken.map(|(day, broken)| format!("{} on {} {}", day.technician_id, day.service_date, breaks(day, broken)));
    format!(
        "The current routes do not hold, so nothing was proposed (minutes are as timed in the given order): {}. Send routes that hold, or a repair proposal for the technician-day",
        days.collect::<Vec<_>>().join("; ")
    )
}
