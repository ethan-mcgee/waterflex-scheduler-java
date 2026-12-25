//! What becomes of a day, against the policy worked out from every plan there is on small days.

mod common;

use common::brute::{Whole, every_plan};
use common::{Random, searched, small_day};
use engine::checker::{Plan, check};
use engine::cost::cents;
use engine::daily::{Answer, Effort, Reason, current, improve, repair};
use engine::day::{Day, Span};
use engine::fairness::busiest;
use engine::problem::Problem;
use engine::replan::with_absence;
use engine::search::{Limits, Tuning};
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

static NEVER: AtomicBool = AtomicBool::new(false);

fn effort(cost: u64, fairness: Option<u64>) -> Effort {
    let count = |iterations| Limits { iterations: Some(iterations), seed: 1, ..Limits::default() };
    Effort { cost: count(cost), fairness: fairness.map(count), tuning: Tuning::default() }
}

/// A small day whose own routes serve every visit but are seldom the best, or `None` when there is no such plan.
fn planned(seed: u64) -> Option<(Day, Problem, Plan)> {
    let mut day = small_day(seed, 2 + seed as usize % 2);
    let (found, _) = searched(&day, seed / 2 % 8)?;
    if !found.unassigned.is_empty() {
        return None;
    }
    day.technicians.iter_mut().zip(found.routes).for_each(|(who, route)| who.route = route);
    let problem = Problem::new(&day).expect("a valid day");
    let own = current(&day, &problem).expect("routes that hold");
    Some((day, problem, own))
}

fn whole(problem: &Problem, plan: &Plan) -> Whole {
    let busiest = busiest(problem, &plan.order());
    Whole { busiest, cost: plan.cost_cents, buffer: plan.buffer_seconds, overtime: plan.overtime_minutes }
}

/// The answer the policy asks for, when the search finds the best plan there is in each phase.
fn policy(plans: &[Whole], own: Whole, ceiling: impl Fn(i64) -> i64, fairness: bool) -> (Reason, Whole) {
    let reference = plans.iter().min_by_key(|plan| (plan.overtime, plan.buffer, plan.cost)).expect("a plan");
    let most = ceiling(cents(reference.cost));
    let fair = |plan: &&Whole| plan.overtime == 0 && plan.buffer <= reference.buffer && cents(plan.cost) <= most;
    let fairest = plans.iter().filter(fair).min_by_key(|plan| (plan.busiest, plan.buffer, plan.cost));
    let best = *fairest.filter(|_| fairness).unwrap_or(reference);
    let best = Whole { cost: cents(best.cost), ..best };
    let reason = if best.overtime > 0 {
        return (Reason::NeedsOvertime, own);
    } else if own.overtime > 0 {
        Reason::LessOvertime
    } else if best.buffer < own.buffer {
        Reason::LessBuffer
    } else if best.busiest > own.busiest && own.cost <= most {
        return (Reason::LessFair, own);
    } else if best.busiest < own.busiest {
        Reason::Fairer
    } else if best.cost < own.cost {
        Reason::Cheaper
    } else {
        return (Reason::NoBetter, own);
    };
    (reason, best)
}

/// Whether the bound is about this plan and no plan like it costs less.
fn bounded(plans: &[Whole], answer: &Answer) -> bool {
    let plan = &answer.plan;
    let like = |other: &&Whole| other.overtime <= plan.overtime_minutes && other.buffer <= plan.buffer_seconds;
    let least = plans.iter().filter(like).map(|plan| cents(plan.cost)).min();
    answer.bound.is_none_or(|bound| least.is_some_and(|least| bound <= least))
}

/// Days that need overtime, whose own routes have more of it than the best plan, or as much and more buffer. On most of
/// them another plan like the day's own costs less than the best one, so the best one's bound is not about it.
const OVERTIME: [u64; 12] = [437, 1436, 1573, 1603, 4586, 4649, 4911, 5656, 7202, 9636, 17_958, 21_882];

#[test]
fn decides_as_the_policy_says() {
    let mut reasons: BTreeMap<String, usize> = BTreeMap::new();
    let (mut runs, mut same, mut bounds, mut loose) = (0, 0, 0, 0);
    for (day, problem, own) in (0..600).chain(OVERTIME).filter_map(planned) {
        let plans = every_plan(&day, &problem);
        let before = whole(&problem, &own);
        // The last ceilings are what the day's own plan costs, so that plan is only just within the budget.
        let phases = [(102, Some(3_000)), (140, Some(3_000)), (102, None), (0, Some(3_000)), (0, None)];
        for (percent, fairness) in phases {
            let ceiling = |cost| if percent > 0 { cost * percent / 100 } else { own.cost_cents };
            let answer = improve(&day, &problem, &own, ceiling, &effort(1_000, fairness), &NEVER).expect("an answer");
            let name = format!("{} at {percent} with {fairness:?}", day.name);
            assert_eq!(check(&day, &answer.plan), Ok(()), "{name}");
            assert!(answer.reason.accepted() || answer.plan == own, "{name}: refused and yet changed");
            assert!(answer.plan.unassigned.is_empty() && bounded(&plans, &answer), "{name}: {:?}", answer.bound);
            let after = whole(&problem, &answer.plan);
            let (reason, best) = policy(&plans, before, ceiling, fairness.is_some());
            let key = |plan: Whole| (plan.overtime, plan.buffer, plan.busiest, plan.cost);
            (runs, bounds) = (runs + 1, bounds + usize::from(answer.bound.is_some()));
            loose += usize::from(answer.bound.is_none() && answer.cheapest.bound.is_some());
            same += usize::from(answer.reason == reason && key(after) == key(best));
            *reasons.entry(format!("{:?}", answer.reason)).or_default() += 1;
        }
    }
    eprintln!("{runs} runs, {same} as the policy says, {bounds} with a bound, {loose} without theirs: {reasons:?}");
    // On the others the search missed the best plan, or found one of several that cost the same and are not as fair.
    assert!(same * 100 >= runs * 98 && bounds * 100 >= runs * 95, "{same} and {bounds} of {runs}");
    assert!(reasons.len() == 7 && loose >= 30, "every reason, and bounds that are not about the plan: {reasons:?}");
}

#[test]
fn repairs_a_day_when_that_is_possible() {
    let (mut runs, mut repaired, mut same, mut certain) = (0, 0, 0, 0);
    for seed in 0..400 {
        let Some((day, _, own)) = planned(seed) else { continue };
        let random = &mut Random::new(seed);
        let who = random.index(day.technicians.len());
        let start = (480 + random.below(400)) * 60;
        let off = Span { start, end: start + (30 + random.below(300)) * 60 };
        // The locked visits may not be possible any more, which only a search can tell.
        let Ok(answer) = repair(&day, &own, who, off, &effort(500, Some(500)), &NEVER) else { continue };
        let changed = with_absence(&day, who, off).expect("a valid day");
        let problem = Problem::new(&changed).expect("a valid day");
        let plans = every_plan(&changed, &problem);
        let rank = |plan: &Whole| (plan.buffer, cents(plan.cost));
        let best = plans.iter().filter(|plan| plan.overtime == 0).map(rank).min();
        runs += 1;
        if answer.reason == Reason::Repaired {
            repaired += 1;
            assert_eq!(check(&changed, &answer.plan), Ok(()), "{}", day.name);
            assert!(answer.plan.unassigned.is_empty() && answer.plan.overtime_minutes == 0, "{}", day.name);
            assert!(bounded(&plans, &answer), "{}: {:?}", day.name, answer.bound);
            same += usize::from(best == Some((answer.plan.buffer_seconds, answer.plan.cost_cents)));
        } else {
            assert_eq!((answer.reason, &answer.plan, answer.bound), (Reason::NotRepaired, &own, None), "{}", day.name);
            // Once it is certain that a visit has no place, there is nothing left to look for.
            let ended = answer.cheapest.fewest > 0 && answer.cheapest.iterations < 1_000;
            assert!(best.is_none() || !ended, "{}: it could be repaired", day.name);
            (same, certain) = (same + usize::from(best.is_none()), certain + usize::from(ended));
        }
    }
    let found = format!("{runs} repairs, {repaired} possible, {certain} certainly not, {same} as they should be");
    eprintln!("{found}");
    assert!(same * 100 >= runs * 98 && repaired * 4 > runs && certain * 4 > runs, "{found}");
}

/// A yardstick day, and searches whose first phase ends at once, because its limit for finding nothing better is so
/// short.
fn impatient(cost: u64, fairness: u64) -> (Day, Problem, Plan, Effort) {
    let text = include_str!("../../../yardstick/days/t10-w2h-1.json");
    let day = Day::from_json(text).expect("a yardstick day");
    let problem = Problem::new(&day).expect("a valid day");
    let own = current(&day, &problem).expect("routes that hold");
    let limits = |time| Limits { time: Some(Duration::from_millis(time)), ..Limits::default() };
    let cost = Limits { unimproved: Some(Duration::from_millis(1)), ..limits(cost) };
    let tuning = Tuning { proof: 0.0, ..Tuning::default() };
    (day, problem, own, Effort { cost, fairness: Some(limits(fairness)), tuning })
}

#[test]
fn time_the_cost_search_leaves_goes_to_the_fairness_phase() {
    let (day, problem, own, effort) = impatient(1_500, 100);
    let began = Instant::now();
    let answer = improve(&day, &problem, &own, |cost| cost * 102 / 100, &effort, &NEVER).expect("an answer");
    assert!(answer.fair.is_some() && answer.bound.is_none());
    assert!((1_400..3_000).contains(&began.elapsed().as_millis()), "{:?}", began.elapsed());
}

#[test]
fn a_repair_takes_the_time_of_both_phases() {
    let (day, _, own, effort) = impatient(400, 400);
    let shift = day.technicians[0].shift;
    let off = Span { start: shift.start, end: shift.start + 7_200 };
    let began = Instant::now();
    let answer = repair(&day, &own, 0, off, &effort, &NEVER).expect("an answer");
    assert_eq!(answer.reason, Reason::Repaired);
    assert!((750..2_000).contains(&began.elapsed().as_millis()), "{:?}", began.elapsed());
}

#[test]
fn a_day_whose_routes_do_not_hold_is_explained() {
    let (mut day, problem, _) = (0..).find_map(planned).expect("a day");
    day.visits.iter_mut().for_each(|visit| visit.service = "another".into());
    let problem = Problem::new(&day).unwrap_or(problem);
    let broken = current(&day, &problem).expect_err("nobody may do the work");
    let wrong: Vec<usize> = broken.iter().map(|broken| broken.unqualified).collect();
    let planned: Vec<usize> = day.technicians.iter().map(|technician| technician.route.len()).collect();
    assert_eq!(wrong, planned);
    // A day that leaves out visits has no plan to improve on.
    day.visits.iter_mut().for_each(|visit| visit.service = "s".into());
    let problem = Problem::new(&day).expect("a valid day");
    day.technicians.iter_mut().for_each(|technician| technician.route.clear());
    let own = current(&day, &problem).expect("empty routes hold");
    assert!(improve(&day, &problem, &own, |cost| cost, &effort(10, None), &NEVER).is_err());
}
