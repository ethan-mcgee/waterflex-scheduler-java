//! The search and its bound against the best plan of all, which is found by trying every order of every split of a small
//! day's visits.

mod common;

use common::brute::{Worth, best};
use common::small_day;
use engine::cost::cents;
use engine::day::Technician;
use engine::problem::Problem;
use engine::search::{Found, Limits, Tuning, search};
use engine::timing::solve;
use std::sync::atomic::AtomicBool;

fn worth(problem: &Problem, found: &Found) -> Worth {
    let timings = found.routes.iter().enumerate().map(|(who, route)| solve(problem, who, route).expect("a timing"));
    let plan = timings.fold(Worth::default(), |sum, timing| sum.with(&timing));
    let absent = found.unassigned.len();
    Worth { value: plan.value + problem.weights.unassigned * absent as i128, absent, ..plan }
}

fn compare(seeds: std::ops::Range<u64>, technicians: usize) {
    let (mut days, mut reached, mut proven, mut late, mut short, mut bounded) = (0, 0, 0, 0, 0, 0);
    for seed in seeds {
        let day = small_day(seed, technicians);
        let problem = Problem::new(&day).expect("a valid day");
        let limits = Limits { time: None, iterations: Some(300), threads: 1, seed };
        let found = search(&day, &problem, limits, Tuning::default(), &AtomicBool::new(false));
        let Some(best) = best(&day, &problem) else {
            assert!(found.is_err(), "{}", day.name);
            continue;
        };
        let Ok(found) = found else {
            // Roads can be so long that locked visits have a way home by another visit only. Such a day is refused.
            let alone = |who: &Technician| solve(&problem, 0, &who.route[..who.locked]).is_none();
            assert!(alone(&day.technicians[0]), "{}: refused", day.name);
            continue;
        };
        let plan = worth(&problem, &found);
        assert_eq!(plan.value, found.value, "{}", day.name);
        assert!(plan.value >= best.value, "{}: nothing is better than the best", day.name);
        days += 1;
        reached += usize::from(plan.value == best.value);
        late += usize::from(best.buffer + best.overtime > 0);
        short += usize::from(!found.unassigned.is_empty());
        let Some(bound) = found.bound else { continue };
        bounded += 1;
        if best.absent <= plan.absent && best.buffer <= plan.buffer && best.overtime <= plan.overtime {
            assert!(bound <= cents(best.cost), "{}: a bound of {bound} above {}", day.name, cents(best.cost));
        }
        if plan.buffer + plan.overtime == 0 && plan.absent == 0 && bound == cents(plan.cost) {
            assert_eq!(cents(plan.cost), cents(best.cost), "{}: proven, but not the best", day.name);
            proven += 1;
        }
    }
    eprintln!(
        "{technicians} technicians: {days} days, {reached} at the best, {proven} proven, {late} with buffer or overtime, {short} short, {bounded} bounded"
    );
    assert!(reached * 100 >= days * 97 && proven * 3 > days && late * 20 > days, "{reached} {proven} {late} of {days}");
}

#[test]
fn a_bound_is_never_above_the_best_plan_of_two() {
    compare(0..600, 2);
}

#[test]
fn a_bound_is_never_above_the_best_plan_of_three() {
    compare(0..400, 3);
}
