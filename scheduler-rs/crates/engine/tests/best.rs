//! The search and its bound against the best plan of all, which is found by trying every order of every split of a small
//! day's visits.

mod common;

use common::brute::{Worth, best};
use common::{Random, searched, small_day};
use engine::cost::cents;
use engine::day::Day;
use engine::problem::Problem;
use engine::replan::in_progress;
use engine::search::{Found, Limits, Tuning, search};
use engine::timing::solve;
use std::sync::atomic::AtomicBool;

fn worth(problem: &Problem, found: &Found) -> Worth {
    let timings = found.routes.iter().enumerate().map(|(who, route)| solve(problem, who, route).expect("a timing"));
    let plan = timings.fold(Worth::default(), |sum, timing| sum.with(&timing));
    let absent = found.unassigned.len();
    Worth { value: plan.value + problem.weights.unassigned * absent as i128, absent, ..plan }
}

fn compare(name: &str, all: impl Iterator<Item = Day>) {
    let (mut days, mut reached, mut proven, mut late, mut bounded) = (0, 0, 0, 0, 0);
    let (mut short, mut certain) = (0, 0);
    for (seed, day) in (0..).zip(all) {
        let problem = Problem::new(&day).expect("a valid day");
        let limits = Limits { iterations: Some(300), seed, ..Limits::default() };
        let found = search(&day, &problem, limits, Tuning::default(), &AtomicBool::new(false));
        let Some(best) = best(&day, &problem) else {
            assert!(found.is_err(), "{}", day.name);
            continue;
        };
        let Ok(found) = found else {
            // Roads can be so long that locked visits have a way home by another visit only. Such a day is refused.
            let mut locked = day.technicians.iter().map(|who| &who.route[..who.locked]).enumerate();
            assert!(locked.any(|(index, route)| solve(&problem, index, route).is_none()), "{}: refused", day.name);
            continue;
        };
        let plan = worth(&problem, &found);
        assert_eq!(plan.value, found.value, "{}", day.name);
        assert!(plan.value >= best.value, "{}: nothing is better than the best", day.name);
        days += 1;
        reached += usize::from(plan.value == best.value);
        late += usize::from(best.buffer + best.overtime > 0);
        assert!(found.fewest <= best.absent, "{}: {} visits need not be left out", day.name, found.fewest);
        short += usize::from(best.absent > 0);
        certain += usize::from(best.absent > 0 && found.fewest == best.absent);
        let Some(bound) = found.bound else { continue };
        bounded += 1;
        if best.absent <= plan.absent && best.buffer <= plan.buffer && best.overtime <= plan.overtime {
            assert!(bound <= cents(best.cost), "{}: a bound of {bound} above {}", day.name, cents(best.cost));
        }
        if plan.buffer + plan.overtime == 0 && plan.absent == found.fewest && bound == cents(plan.cost) {
            assert_eq!(cents(plan.cost), cents(best.cost), "{}: proven, but not the best", day.name);
            proven += 1;
        }
    }
    eprintln!(
        "{name}: {days} days, {reached} at the best, {proven} proven, {late} with buffer or overtime, {bounded} bounded; {short} days leave out visits, {certain} for certain"
    );
    assert!(reached * 100 >= days * 97 && proven * 2 > days && late * 20 > days, "{reached} {proven} {late} of {days}");
    assert!(certain * 100 >= short * 95 && short * 10 > days, "{certain} of {short}");
}

#[test]
fn a_bound_is_never_above_the_best_plan_of_two() {
    compare("two technicians", (0..600).map(|seed| small_day(seed, 2)));
}

#[test]
fn a_bound_is_never_above_the_best_plan_of_three() {
    compare("three technicians", (0..400).map(|seed| small_day(seed, 3)));
}

#[test]
fn a_bound_is_never_above_the_best_plan_of_a_day_in_progress() {
    let begun = (0..600).filter_map(|seed| {
        let day = small_day(seed, 3);
        let (_, plan) = searched(&day, 1)?;
        let now = (480 + Random::new(seed).below(300)) * 60;
        Some(in_progress(&day, &plan, now).expect("a day in progress"))
    });
    compare("in progress", begun);
}
