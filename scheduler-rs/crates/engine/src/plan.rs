//! A plan while it is searched: each technician's order of visits with what a move needs to know about it.

use crate::day::Leg;
use crate::problem::Problem;
use crate::random::mix;
use crate::segment::{Bound, Stretch, bound};
use crate::timing::{solve, value};

/// A technician's visits, timed.
#[derive(Debug, Clone, Default)]
pub(crate) struct Route {
    pub(crate) visits: Vec<usize>,
    /// The route's part of the plan's value.
    pub(crate) value: i128,
    /// Stands for the technician and the order of visits.
    pub(crate) hash: u64,
    /// The bound's pieces: the visits up to each position, and those from it on.
    heads: Vec<Stretch>,
    tails: Vec<Stretch>,
}

/// Where a visit fits best in a route.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Fit {
    /// The route's value with the visit.
    pub(crate) value: i128,
    pub(crate) position: usize,
}

/// Random numbers for each step from one place to the next. A route's hash is those of its steps together: the steps
/// out of a start point spell out one order only.
#[derive(Debug, Clone)]
pub(crate) struct Keys {
    places: usize,
    steps: Vec<u64>,
    visits: Vec<u64>,
}

impl Keys {
    pub(crate) fn new(problem: &Problem) -> Self {
        let places = problem.technicians.len() + problem.visits.len();
        let mut state = 0x5EED;
        Self {
            places,
            steps: (0..places * places).map(|_| mix(&mut state)).collect(),
            visits: problem.visits.iter().map(|_| mix(&mut state)).collect(),
        }
    }

    fn route(&self, problem: &Problem, technician: usize, visits: &[usize]) -> u64 {
        let (mut at, mut hash) = (technician, 0);
        for &visit in visits {
            let next = problem.place(visit);
            hash ^= self.steps[at * self.places + next];
            at = next;
        }
        hash ^ self.steps[at * self.places + technician]
    }

    /// The key of the question where this visit fits best in this route.
    #[inline]
    pub(crate) fn question(&self, route: &Route, visit: usize) -> u64 {
        route.hash ^ self.visits[visit]
    }
}

impl Route {
    /// The visits in this order, not timed yet.
    pub(crate) fn new(visits: Vec<usize>) -> Self {
        Self { visits, ..Self::default() }
    }

    /// Times the visits in this order. Returns whether a timing holds; without one the route is not usable.
    pub(crate) fn retime(&mut self, problem: &Problem, keys: &Keys, technician: usize) -> bool {
        let Some(timing) = solve(problem, technician, &self.visits) else { return false };
        self.value = timing.value;
        self.hash = keys.route(problem, technician, &self.visits);
        self.measure(problem, technician)
    }

    /// Works out the bound's pieces. Returns whether roads connect the visits in this order.
    pub(crate) fn measure(&mut self, problem: &Problem, technician: usize) -> bool {
        self.heads.clear();
        self.tails.clear();
        if self.visits.is_empty() || problem.technicians[technician].blocks.len() != 1 {
            return true;
        }
        let road = |from: usize, to: usize| problem.onward(problem.place(from), to);
        let mut head = Stretch::visit(problem, self.visits[0]);
        self.heads.push(head);
        for pair in self.visits.windows(2) {
            let Some(leg) = road(pair[0], pair[1]) else { return false };
            head = head.join(leg, &Stretch::visit(problem, pair[1]));
            self.heads.push(head);
        }
        let mut tail = Stretch::visit(problem, self.visits[self.visits.len() - 1]);
        self.tails.push(tail);
        for pair in self.visits.windows(2).rev() {
            let Some(leg) = road(pair[0], pair[1]) else { return false };
            tail = Stretch::visit(problem, pair[0]).join(leg, &tail);
            self.tails.push(tail);
        }
        self.tails.reverse();
        true
    }

    /// The least the route can cost with the visit in this position.
    pub(crate) fn bound_with(&self, problem: &Problem, technician: usize, visit: usize, position: usize) -> Bound {
        if problem.technicians[technician].blocks.len() > 1 {
            return Bound::Unknown;
        }
        let place = problem.place(visit);
        let before = position.checked_sub(1).map(|index| self.visits[index]);
        let after = self.visits.get(position).copied();
        let reach =
            |from: Option<usize>, to: usize| problem.onward(from.map_or(technician, |from| problem.place(from)), to);
        let Some(there) = reach(before, visit) else { return Bound::Hopeless };
        let mut middle = Stretch::visit(problem, visit);
        let mut out: Leg = there;
        if position > 0 {
            middle = self.heads[position - 1].join(there, &middle);
            let Some(first) = reach(None, self.visits[0]) else { return Bound::Hopeless };
            out = first;
        }
        let back = if let Some(after) = after {
            let Some(on) = problem.onward(place, after) else { return Bound::Hopeless };
            middle = middle.join(on, &self.tails[position]);
            problem.homeward(self.visits[self.visits.len() - 1], technician)
        } else {
            problem.homeward(visit, technician)
        };
        back.map_or(Bound::Hopeless, |back| bound(problem, technician, out, &middle, back))
    }

    /// The cheapest place for the visit after the locked ones, or `None` when it fits nowhere. Places are timed in the
    /// order of their bounds, so most are never timed.
    pub(crate) fn fit(
        &self,
        problem: &Problem,
        technician: usize,
        locked: usize,
        visit: usize,
        room: &mut Room,
    ) -> Option<Fit> {
        room.places.clear();
        for position in locked..=self.visits.len() {
            match self.bound_with(problem, technician, visit, position) {
                Bound::Hopeless => {}
                Bound::Unknown => room.places.push((i64::MIN, position)),
                Bound::Cost(least) => room.places.push((least, position)),
            }
        }
        room.places.sort_unstable();
        let mut best: Option<Fit> = None;
        for &(least, position) in &room.places {
            if best.is_some_and(|best| i128::from(least) >= best.value) {
                break;
            }
            room.order.clear();
            room.order.extend_from_slice(&self.visits[..position]);
            room.order.push(visit);
            room.order.extend_from_slice(&self.visits[position..]);
            if let Some(value) = value(problem, technician, &room.order)
                && best.is_none_or(|best| value < best.value)
            {
                best = Some(Fit { value, position });
            }
        }
        best
    }
}

/// Working space, kept between questions.
#[derive(Debug, Clone, Default)]
pub(crate) struct Room {
    places: Vec<(i64, usize)>,
    order: Vec<usize>,
}

/// Answers to where a visit fits best in a route. Only the plan's own routes are ever timed into its value, so an answer
/// to another question with the same key could cost a move but never misstate a plan.
#[derive(Debug, Clone)]
pub(crate) struct Fits {
    slots: Vec<(u64, Option<Fit>)>,
    mask: usize,
}

impl Fits {
    pub(crate) fn new(bits: u32) -> Self {
        // Key 0 marks a free slot.
        Self { slots: vec![(0, None); 1 << bits], mask: (1 << bits) - 1 }
    }

    #[inline]
    pub(crate) fn answer(&mut self, key: u64, find: impl FnOnce() -> Option<Fit>) -> Option<Fit> {
        let slot = &mut self.slots[key as usize & self.mask];
        if slot.0 != key || key == 0 {
            *slot = (key, find());
        }
        slot.1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::day::Day;

    /// The best place found by timing every one of them.
    fn every(problem: &Problem, technician: usize, locked: usize, route: &[usize], visit: usize) -> Option<i128> {
        let with = |position: usize| {
            let mut order = route.to_vec();
            order.insert(position, visit);
            solve(problem, technician, &order).map(|timing| timing.value)
        };
        (locked..=route.len()).filter_map(with).min()
    }

    #[test]
    fn a_fit_is_the_best_of_every_place() {
        let (mut fits, mut none) = (0, 0);
        for name in ["t10-w4h-1", "rules-t10-w2h-2", "rules-t10-w4h-1", "t5-w2h-3"] {
            let path = format!("{}/../../yardstick/days/{name}.json", env!("CARGO_MANIFEST_DIR"));
            let day = Day::from_json(&std::fs::read_to_string(path).expect("a yardstick day")).expect("a valid day");
            let (problem, room) = (Problem::new(&day).expect("a valid day"), &mut Room::default());
            let keys = Keys::new(&problem);
            for (technician, planned) in day.technicians.iter().enumerate() {
                let mut route = Route::new(planned.route.clone());
                assert!(route.retime(&problem, &keys, technician));
                for visit in (0..problem.visits.len()).filter(|visit| !planned.route.contains(visit)) {
                    for locked in 0..=planned.route.len().min(1) {
                        let found = route.fit(&problem, technician, locked, visit, room);
                        let best = every(&problem, technician, locked, &planned.route, visit);
                        assert_eq!(found.map(|fit| fit.value), best, "{name}: visit {visit}, technician {technician}");
                        if let Some(fit) = found {
                            assert!(fit.position >= locked);
                            fits += 1;
                        } else {
                            none += 1;
                        }
                    }
                }
            }
        }
        assert!(fits > 100 && none > 100, "{fits} fits and {none} without one say too little");
    }

    #[test]
    fn a_hash_stands_for_one_technician_and_order() {
        let path = format!("{}/../../yardstick/days/t3-w2h-1.json", env!("CARGO_MANIFEST_DIR"));
        let day = Day::from_json(&std::fs::read_to_string(path).expect("a yardstick day")).expect("a valid day");
        let problem = Problem::new(&day).expect("a valid day");
        let keys = Keys::new(&problem);
        let mut seen = std::collections::HashSet::new();
        let orders: [&[usize]; 8] = [&[], &[0], &[1], &[0, 1], &[1, 0], &[0, 1, 2], &[2, 1, 0], &[1, 0, 2]];
        for technician in 0..3 {
            for order in orders {
                assert!(seen.insert(keys.route(&problem, technician, order)), "{technician} and {order:?}");
            }
        }
    }
}
