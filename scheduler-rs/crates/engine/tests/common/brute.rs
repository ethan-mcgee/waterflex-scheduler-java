//! The best plan of all for a small day, found by trying every order of every split of its visits.

use engine::day::Day;
use engine::fairness::Share;
use engine::problem::Problem;
use engine::timing::{Timing, solve};

/// What a plan is worth and what it uses.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Worth {
    pub value: i128,
    pub cost: i64,
    pub buffer: i64,
    pub overtime: i64,
    pub absent: usize,
}

impl Worth {
    pub fn with(self, timing: &Timing) -> Self {
        Self {
            value: self.value + timing.value,
            cost: self.cost + timing.cost,
            buffer: self.buffer + timing.buffer,
            overtime: self.overtime + timing.overtime,
            absent: 0,
        }
    }
}

/// The bits of these visits.
fn set(order: &[usize]) -> usize {
    order.iter().map(|visit| 1_usize << visit).sum()
}

/// Calls `each` with every order of every set of visits this technician could do, and with its timing.
pub fn orders(day: &Day, problem: &Problem, technician: usize, mut each: impl FnMut(&[usize], Timing)) {
    let count = problem.visits.len();
    let locked = &day.technicians[technician].route[..day.technicians[technician].locked];
    let theirs = |visit: &usize| {
        day.technicians
            .iter()
            .enumerate()
            .any(|(who, other)| who != technician && other.route[..other.locked].contains(visit))
    };
    let mut orders = vec![locked.to_vec()];
    while let Some(order) = orders.pop() {
        if order.iter().all(|&visit| problem.qualified(technician, visit))
            && let Some(timing) = solve(problem, technician, &order)
        {
            each(&order, timing);
        }
        for visit in (0..count).filter(|visit| !order.contains(visit) && !theirs(visit)) {
            orders.push(order.iter().copied().chain([visit]).collect());
        }
    }
}

/// The best timing of each set of visits this technician could do, by the set's bits.
fn sets(day: &Day, problem: &Problem, technician: usize) -> Vec<Option<Timing>> {
    let mut best: Vec<Option<Timing>> = vec![None; 1 << problem.visits.len()];
    orders(day, problem, technician, |order, timing| {
        let set = set(order);
        if best[set].as_ref().is_none_or(|known| timing.value < known.value) {
            best[set] = Some(timing);
        }
    });
    best
}

/// A plan that serves every visit, or the part of it that some technicians do.
#[derive(Debug, Clone, Copy, Default)]
pub struct Whole {
    /// The busiest technician that fairness counts.
    pub busiest: Option<Share>,
    pub cost: i64,
    pub buffer: i64,
    pub overtime: i64,
}

/// Every plan that serves every visit, without those that another one beats in everything it uses for the same split of
/// the visits.
pub fn every_plan(day: &Day, problem: &Problem) -> Vec<Whole> {
    let all = 1_usize << problem.visits.len();
    let mut plans = vec![(0, Whole::default())];
    for technician in 0..problem.technicians.len() {
        let mut own: Vec<Vec<Timing>> = vec![Vec::new(); all];
        orders(day, problem, technician, |order, timing| {
            let set = set(order);
            let uses = |one: &Timing| [one.paid, one.cost, one.buffer, one.overtime];
            let no_worse = |one: &Timing, two: &Timing| uses(one).iter().zip(uses(two)).all(|(one, two)| *one <= two);
            if !own[set].iter().any(|known| no_worse(known, &timing)) {
                own[set].retain(|known| !no_worse(&timing, known));
                own[set].push(timing);
            }
        });
        let who = &problem.technicians[technician];
        let mut next = Vec::new();
        for (done, plan) in &plans {
            for (set, timing) in
                own.iter().enumerate().flat_map(|(set, timings)| timings.iter().map(move |one| (set, one)))
            {
                if done & set == 0 {
                    let share = who.counted.then_some(Share { paid: timing.paid, capacity: who.capacity });
                    let whole = Whole {
                        busiest: plan.busiest.max(share),
                        cost: plan.cost + timing.cost,
                        buffer: plan.buffer + timing.buffer,
                        overtime: plan.overtime + timing.overtime,
                    };
                    next.push((done | set, whole));
                }
            }
        }
        plans = next;
    }
    plans.into_iter().filter(|(done, _)| *done == all - 1).map(|(_, plan)| plan).collect()
}

/// The best plan of all, or `None` when the locked visits cannot be done.
pub fn best(day: &Day, problem: &Problem) -> Option<Worth> {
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
