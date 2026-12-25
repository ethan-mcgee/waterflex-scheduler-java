//! The search and its bound against the best plan of all, which is found by trying every order of every split of a small
//! day's visits.

mod common;

use common::small_day;
use engine::cost::cents;
use engine::day::{Day, Technician};
use engine::problem::Problem;
use engine::search::{Found, Limits, Tuning, search};
use engine::timing::{Timing, solve};
use std::sync::atomic::AtomicBool;

/// What a plan is worth and what it uses.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Worth {
    value: i128,
    cost: i64,
    buffer: i64,
    overtime: i64,
    absent: usize,
}

impl Worth {
    fn with(self, timing: &Timing) -> Self {
        Self {
            value: self.value + timing.value,
            cost: self.cost + timing.cost,
            buffer: self.buffer + timing.buffer,
            overtime: self.overtime + timing.overtime,
            absent: 0,
        }
    }
}

/// The best timing of each set of visits this technician could do, by the set's bits.
fn sets(day: &Day, problem: &Problem, technician: usize) -> Vec<Option<Timing>> {
    let count = problem.visits.len();
    let locked = &day.technicians[technician].route[..day.technicians[technician].locked];
    let theirs = |visit: &usize| {
        day.technicians
            .iter()
            .enumerate()
            .any(|(who, other)| who != technician && other.route[..other.locked].contains(visit))
    };
    let mut best: Vec<Option<Timing>> = vec![None; 1 << count];
    let mut orders = vec![locked.to_vec()];
    while let Some(order) = orders.pop() {
        if order.iter().all(|&visit| problem.qualified(technician, visit))
            && let Some(timing) = solve(problem, technician, &order)
        {
            let known = &mut best[order.iter().map(|visit| 1_usize << visit).sum::<usize>()];
            if known.as_ref().is_none_or(|known| timing.value < known.value) {
                *known = Some(timing);
            }
        }
        for visit in (0..count).filter(|visit| !order.contains(visit) && !theirs(visit)) {
            orders.push(order.iter().copied().chain([visit]).collect());
        }
    }
    best
}

/// The best plan of all, or `None` when the locked visits cannot be done.
fn best(day: &Day, problem: &Problem) -> Option<Worth> {
    let all = 1_usize << problem.visits.len();
    let mut plans: Vec<Option<Worth>> = vec![None; all];
    plans[0] = Some(Worth::default());
    for technician in 0..problem.technicians.len() {
        let own = sets(day, problem, technician);
        let mut next: Vec<Option<Worth>> = vec![None; all];
        for (done, plan) in plans.iter().enumerate().filter_map(|(done, plan)| Some((done, (*plan)?))) {
            for (set, timing) in own.iter().enumerate().filter(|(set, _)| done & set == 0) {
                let Some(timing) = timing else { continue };
                let plan = plan.with(timing);
                if next[done | set].is_none_or(|known| plan.value < known.value) {
                    next[done | set] = Some(plan);
                }
            }
        }
        plans = next;
    }
    let left = |done: usize| (all - 1 - done).count_ones();
    let whole = plans.iter().enumerate().filter_map(|(done, plan)| {
        let (plan, absent) = ((*plan)?, left(done));
        let value = plan.value + problem.weights.unassigned * i128::from(absent);
        Some(Worth { value, absent: absent as usize, ..plan })
    });
    whole.min_by_key(|plan| plan.value)
}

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
