//! Route generation: a cost no plan can beat, and the best plan that can be put together from every route seen.
//!
//! The master program chooses among routes so that every visit is covered, and its dual prices say what each visit is
//! worth. Pricing ([`crate::pricing`]) then looks for routes worth more than they cost. When there are none left, the
//! program's value is a bound on every plan. The bound itself is never read from the floating-point solver: the prices
//! are rounded to whole numerators first, and any prices at all give a bound that holds,
//! `sum of prices + sum over technicians of min(0, the cheapest route at those prices)`. Overtime and visits left out
//! have a price as well when the best plan known has any, and that plan's amount of them is allowed.

use crate::cost::{NUMERATORS_PER_CENT, cents};
use crate::interrupt;
use crate::pricing::{Mode, Priced, Pricer, Scope, Worth, whole_minutes};
use crate::problem::Problem;
use crate::timing::solve;
use highs::{ColProblem, HighsModelStatus, HighsSolutionStatus, HighsStatus, Model, Row, Sense};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Instant;

/// Routes added to the program for each technician in a round.
const ADDED: usize = 30;
/// The most routes the last integer step may choose from.
const CHOICES: usize = 20_000;
/// The parts of the gap within which an integer step looks for routes, one step after the other.
const SHARES: [f64; 3] = [0.1, 0.4, 1.0];
/// The part of the time left that an integer step may take: the solver does not look at the clock all the time.
const PATIENCE: f64 = 0.8;
/// The nodes an integer step opens at most in a search.
pub(crate) const NODES: i32 = 5_000;

/// A route the program may choose.
#[derive(Debug, Clone)]
struct Column {
    technician: usize,
    visits: Vec<usize>,
    /// The cost and overtime the program counts, never above the real ones.
    cost: i64,
    overtime: i64,
    /// Whether a plan may hold it: it keeps every rule and uses no more than the scope allows.
    real: bool,
}

/// What generation needs to know.
pub(crate) struct Task<'a> {
    pub(crate) problem: &'a Problem,
    /// Each technician's locked visits.
    pub(crate) locked: Vec<&'a [usize]>,
    /// The best plan known.
    pub(crate) plan: Vec<Vec<usize>>,
    /// Other routes, with their technicians.
    pub(crate) pool: Vec<(usize, Vec<usize>)>,
    pub(crate) threads: usize,
    /// The most nodes an integer step may open.
    pub(crate) nodes: i32,
    pub(crate) until: Option<Instant>,
    pub(crate) cancel: &'a AtomicBool,
}

/// What generation found.
#[derive(Debug, Clone, Default)]
pub(crate) struct Outcome {
    /// The least whole cents any plan can cost that leaves out no more visits and uses no more buffer and overtime than
    /// the best plan known, or `None` when that was not finished.
    pub(crate) bound: Option<i64>,
    /// A better plan.
    pub(crate) plan: Option<Vec<Vec<usize>>>,
    /// The routes the program chose among, worth having at the start of another generation.
    pub(crate) routes: Vec<(usize, Vec<usize>)>,
}

/// What a plan costs and what it uses that is scarce.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Uses {
    pub(crate) cost: i64,
    pub(crate) buffer: i64,
    pub(crate) overtime: i64,
    /// The visits left out.
    pub(crate) absent: usize,
}

impl Uses {
    pub(crate) fn of<'a>(problem: &Problem, plan: impl IntoIterator<Item = &'a [usize]>) -> Option<Self> {
        let start = Self { absent: problem.visits.len(), ..Self::default() };
        plan.into_iter().enumerate().try_fold(start, |sum, (technician, route)| {
            let timing = solve(problem, technician, route)?;
            Some(Self {
                cost: sum.cost + timing.cost,
                buffer: sum.buffer + timing.buffer,
                overtime: sum.overtime + timing.overtime,
                absent: sum.absent.checked_sub(route.len())?,
            })
        })
    }

    /// Whether this plan uses no more than that one, whatever they cost.
    pub(crate) fn within(&self, other: &Self) -> bool {
        self.buffer <= other.buffer && self.overtime <= other.overtime && self.absent <= other.absent
    }

    /// Whether the cost is all there is to improve.
    pub(crate) fn only_costs(&self) -> bool {
        self.within(&Self::default())
    }
}

/// Bounds the day's cost and looks for a cheaper plan.
pub(crate) fn generate(task: &Task) -> Outcome {
    // A solver that fails has proven nothing; the plan already found stands.
    run(task).unwrap_or_default()
}

fn run(task: &Task) -> Option<Outcome> {
    let problem = task.problem;
    let known = Uses::of(problem, task.plan.iter().map(Vec::as_slice))?;
    let mut cost = known.cost;
    if !whole_minutes(problem) || problem.visits.is_empty() {
        return None;
    }
    let scope = Scope { buffer: known.buffer > 0, overtime: known.overtime > 0 };
    let mut taken = vec![false; problem.visits.len()];
    task.locked.iter().copied().flatten().for_each(|&visit| taken[visit] = true);
    let pricers = (0..problem.technicians.len())
        .map(|technician| Pricer::new(problem, technician, task.locked[technician], &taken, scope))
        .collect::<Option<Vec<_>>>()?;

    let mut master = Master::new(problem, scope, &known)?;
    for (technician, route) in task.plan.iter().enumerate().filter(|(_, route)| !route.is_empty()) {
        master.add(technician, route.clone(), None).ok()?;
    }
    let mut store = Store::new(problem, scope, &task.pool);
    let mut outcome = Outcome::default();
    // The best bound so far, and the one at the last prices, which is what the gap of a route is measured from.
    let (mut mode, mut best, mut last) = (Mode::Quick, i64::MIN, i64::MIN);
    let prices = loop {
        if task.over() {
            return Some(outcome);
        }
        let prices = master.solve().ok()??;
        // Routes seen before cost nothing to look through, so pricing starts when they have no more to offer.
        let mut added = 0;
        for (technician, visits) in store.worth(&prices) {
            added += usize::from(master.add(technician, visits, None).ok()?);
        }
        if added > 0 {
            continue;
        }
        let Some(found) = task.price(&pricers, &prices, 0, mode, ADDED) else { return Some(outcome) };
        if mode == Mode::Exact {
            let cheapest = found.iter().map(|routes| routes.first().map_or(0, |route| route.reduced));
            last = prices.sum(&known) + cheapest.sum::<i64>();
            best = best.max(last);
            outcome.bound = Some(cents(best));
            if cents(best) >= cents(cost) {
                return Some(outcome);
            }
        }
        for (technician, routes) in found.into_iter().enumerate() {
            for route in routes {
                added += usize::from(master.add(technician, route.visits, Some((route.cost, route.overtime))).ok()?);
            }
        }
        match (added, mode) {
            // Few new routes mean that the prices have settled, and only exact pricing gives a bound.
            (_, Mode::Quick) if added < pricers.len() => mode = Mode::Exact,
            (0, Mode::Exact) => break prices,
            _ => {}
        }
    };

    // The most promising routes go first: each better plan narrows the gap, and with it the routes that still matter.
    // With no buffer about, those are all the routes there are. With no overtime either, the last step is a proof.
    let mut known = known;
    for share in SHARES {
        if task.over() || cents(best) >= cents(cost) {
            break;
        }
        let gap = ((cost - last) as f64 * share) as i64 + 1;
        let choices = if !scope.buffer {
            let Some(found) = task.price(&pricers, &prices, gap, Mode::Every, CHOICES) else { break };
            if found.iter().map(Vec::len).sum::<usize>() >= CHOICES {
                break;
            }
            let routes = found.into_iter().enumerate();
            let routes =
                routes.flat_map(|(technician, routes)| routes.into_iter().map(move |route| (technician, route)));
            routes.filter_map(|(technician, route)| column(problem, scope, technician, route.visits, None)).collect()
        } else {
            let seen = master.columns.iter().chain(&store.columns);
            seen.filter(|column| column.real && prices.reduced(column) < gap).cloned().collect()
        };
        let start = outcome.plan.as_ref().unwrap_or(&task.plan);
        let Some((plan, finished)) = choose(task, cheapest(choices), start, &known) else { break };
        let better = Uses::of(problem, plan.iter().map(Vec::as_slice)).filter(|better| better.within(&known));
        let Some(better) = better else { break };
        if better.absent < known.absent || better.cost < cost {
            (known, cost, outcome.plan) = (better, better.cost, Some(plan));
        }
        if finished && share == 1.0 && scope == (Scope { buffer: false, overtime: false }) {
            // Nothing outside the choices can be in a cheaper plan, so the best of them is the best there is. The
            // integer program is solved in floating point, so its last digits are given away.
            best = best.max(cost - NUMERATORS_PER_CENT / 1000);
            outcome.bound = Some(cents(best));
        }
    }
    outcome.routes = master.columns.into_iter().map(|column| (column.technician, column.visits)).collect();
    Some(outcome)
}

impl Task<'_> {
    fn over(&self) -> bool {
        self.cancel.load(Ordering::Relaxed) || self.until.is_some_and(|until| Instant::now() >= until)
    }

    /// Prices every technician, several at once.
    fn price(
        &self,
        pricers: &[Pricer],
        prices: &Prices,
        below: i64,
        mode: Mode,
        most: usize,
    ) -> Option<Vec<Vec<Priced>>> {
        let one = |technician: usize| {
            pricers[technician].price(
                &Worth { visits: &prices.visits, own: prices.technicians[technician], late: prices.overtime },
                below,
                mode,
                most,
                &|| self.over(),
            )
        };
        if self.threads < 2 {
            return (0..pricers.len()).map(one).collect();
        }
        let next = AtomicUsize::new(0);
        let mut found: Vec<Option<Vec<Priced>>> = vec![None; pricers.len()];
        std::thread::scope(|scope| {
            let work = || {
                let mut done = Vec::new();
                loop {
                    let technician = next.fetch_add(1, Ordering::Relaxed);
                    if technician >= pricers.len() || self.over() {
                        return done;
                    }
                    done.push((technician, one(technician)));
                }
            };
            let threads: Vec<_> = (0..self.threads.min(pricers.len())).map(|_| scope.spawn(work)).collect();
            for thread in threads {
                for (technician, routes) in thread.join().unwrap_or_default() {
                    found[technician] = routes;
                }
            }
        });
        found.into_iter().collect()
    }
}

/// What each visit and technician is worth, in whole numerators.
#[derive(Debug, Clone)]
struct Prices {
    /// At least 0.
    visits: Vec<i64>,
    /// At most 0.
    technicians: Vec<i64>,
    /// What a minute of overtime and a visit left out cost, at least 0.
    overtime: i64,
    absent: i64,
}

impl Prices {
    fn reduced(&self, column: &Column) -> i64 {
        let worth = column.visits.iter().map(|&visit| self.visits[visit]).sum::<i64>();
        column.cost + self.overtime * column.overtime - worth - self.technicians[column.technician]
    }

    /// The least a plan within these uses costs, before what its routes are worth more than they cost.
    fn sum(&self, uses: &Uses) -> i64 {
        // A visit worth more than leaving it out costs would be left out.
        let absent: i64 = match uses.absent {
            0 => 0,
            _ => self.visits.iter().map(|worth| (self.absent - worth).min(0)).sum(),
        };
        let covered = self.visits.iter().chain(&self.technicians).sum::<i64>();
        covered + absent - self.overtime * uses.overtime - self.absent * uses.absent as i64
    }
}

fn column(
    problem: &Problem,
    scope: Scope,
    technician: usize,
    visits: Vec<usize>,
    least: Option<(i64, i64)>,
) -> Option<Column> {
    let timing = solve(problem, technician, &visits)
        .filter(|timing| (scope.buffer || timing.buffer == 0) && (scope.overtime || timing.overtime == 0));
    let real = timing.map(|timing| (timing.cost, timing.overtime));
    let (cost, overtime) = match (real, least) {
        (Some(real), Some(least)) => real.min(least),
        (real, least) => real.or(least)?,
    };
    Some(Column { technician, visits, cost, overtime, real: real.is_some() })
}

/// For each technician and set of visits the cheapest order, in an order that is always the same.
fn cheapest(mut columns: Vec<Column>) -> Vec<Column> {
    columns.sort_unstable_by(|one, two| {
        (one.technician, one.cost, &one.visits).cmp(&(two.technician, two.cost, &two.visits))
    });
    let mut sets = HashSet::new();
    columns.retain(|column| {
        let mut set = column.visits.clone();
        set.sort_unstable();
        sets.insert((column.technician, set))
    });
    columns
}

/// The routes the search has seen.
struct Store {
    columns: Vec<Column>,
}

impl Store {
    fn new(problem: &Problem, scope: Scope, pool: &[(usize, Vec<usize>)]) -> Self {
        let routes = pool.iter().filter(|(_, visits)| !visits.is_empty());
        let columns = routes.filter_map(|(who, visits)| column(problem, scope, *who, visits.clone(), None)).collect();
        Self { columns: cheapest(columns) }
    }

    /// Each technician's routes that are worth more than they cost, the best few.
    fn worth(&mut self, prices: &Prices) -> Vec<(usize, Vec<usize>)> {
        let mut found: Vec<(usize, i64, usize)> = Vec::new();
        for (index, column) in self.columns.iter().enumerate() {
            let reduced = prices.reduced(column);
            // A thousandth of a cent, so that rounding does not bring the same routes back.
            if reduced < -NUMERATORS_PER_CENT / 1000 {
                found.push((column.technician, reduced, index));
            }
        }
        found.sort_unstable();
        let mut of = (usize::MAX, 0);
        found.retain(|&(technician, ..)| {
            of = if of.0 == technician { (technician, of.1 + 1) } else { (technician, 0) };
            of.1 < ADDED
        });
        found.into_iter().map(|(technician, _, index)| (technician, self.columns[index].visits.clone())).collect()
    }
}

/// The linear program: the cheapest mix of routes that covers every visit, with at most one route for each technician.
struct Master<'a> {
    problem: &'a Problem,
    scope: Scope,
    model: Option<Model>,
    rows: Vec<Row>,
    columns: Vec<Column>,
    inside: HashSet<(usize, Vec<usize>)>,
}

/// Silences the solver and keeps it to the thread that calls it.
fn quiet(model: &mut Model) -> Option<()> {
    model.make_quiet();
    model.try_set_option("threads", 1).ok()
}

fn price(numerators: i64) -> f64 {
    numerators as f64 / NUMERATORS_PER_CENT as f64
}

impl<'a> Master<'a> {
    /// The empty program for plans within these uses.
    fn new(problem: &'a Problem, scope: Scope, uses: &Uses) -> Option<Self> {
        let mut start = ColProblem::default();
        let mut rows: Vec<Row> = problem.visits.iter().map(|_| start.add_row(1.0..)).collect();
        rows.extend(problem.technicians.iter().map(|_| start.add_row(..=1.0)));
        rows.extend([start.add_row(..=uses.overtime as f64), start.add_row(..=uses.absent as f64)]);
        if uses.absent > 0 {
            let last = rows[rows.len() - 1];
            for &row in &rows[..problem.visits.len()] {
                start.add_column(0.0, 0.0.., [(row, 1.0), (last, 1.0)]);
            }
        }
        let mut model = start.try_optimise(Sense::Minimise).ok()?;
        quiet(&mut model)?;
        Some(Self { problem, scope, model: Some(model), rows, columns: Vec::new(), inside: HashSet::new() })
    }

    /// Adds a route unless the program has it. Returns whether it was new.
    fn add(&mut self, technician: usize, visits: Vec<usize>, least: Option<(i64, i64)>) -> Result<bool, HighsStatus> {
        let Some(column) = column(self.problem, self.scope, technician, visits, least) else { return Ok(false) };
        if !self.inside.insert((technician, column.visits.clone())) {
            return Ok(false);
        }
        let own = self.problem.visits.len() + technician;
        let mut covers: Vec<(Row, f64)> = column.visits.iter().map(|&visit| (self.rows[visit], 1.0)).collect();
        covers.push((self.rows[own], 1.0));
        if column.overtime > 0 {
            covers.push((self.rows[self.rows.len() - 2], column.overtime as f64));
        }
        let model = self.model.as_mut().ok_or(HighsStatus::Error)?;
        model.try_add_column(price(column.cost), 0.0.., covers)?;
        self.columns.push(column);
        Ok(true)
    }

    /// Solves the program and returns its prices, or `None` when it has no solution.
    fn solve(&mut self) -> Result<Option<Prices>, HighsStatus> {
        let solved = self.model.take().ok_or(HighsStatus::Error)?.try_solve()?;
        let optimal = solved.status() == HighsModelStatus::Optimal;
        let duals: Vec<i64> = solved
            .get_solution()
            .dual_rows()
            .iter()
            .map(|dual| (dual * NUMERATORS_PER_CENT as f64).round() as i64)
            .collect();
        self.model = Some(solved.into());
        if !optimal {
            return Ok(None);
        }
        let (visits, others) = duals.split_at(self.problem.visits.len());
        let (technicians, limits) = others.split_at(self.problem.technicians.len());
        Ok(Some(Prices {
            visits: visits.iter().map(|&dual| dual.max(0)).collect(),
            technicians: technicians.iter().map(|&dual| dual.min(0)).collect(),
            overtime: (-limits[0]).max(0),
            absent: (-limits[1]).max(0),
        }))
    }
}

/// The best plan from these routes within these uses, and whether nothing better can be made of them.
fn choose(
    task: &Task,
    mut choices: Vec<Column>,
    start: &[Vec<usize>],
    limits: &Uses,
) -> Option<(Vec<Vec<usize>>, bool)> {
    let problem = task.problem;
    let strict = Scope { buffer: limits.buffer > 0, overtime: limits.overtime > 0 };
    let given: HashSet<(usize, &[usize])> = start
        .iter()
        .enumerate()
        .filter(|(_, route)| !route.is_empty())
        .map(|(who, route)| (who, route.as_slice()))
        .collect();
    choices.retain(|column| !given.contains(&(column.technician, column.visits.as_slice())));
    let first = choices.len();
    for &(technician, route) in &given {
        choices.push(column(problem, strict, technician, route.to_vec(), None)?);
    }
    choices[first..].sort_unstable_by_key(|column| column.technician);
    let mut program = ColProblem::default();
    let mut rows: Vec<Row> = problem.visits.iter().map(|_| program.add_row(1.0..=1.0)).collect();
    rows.extend(problem.technicians.iter().map(|_| program.add_row(..=1.0)));
    let buffer = program.add_row(..=limits.buffer as f64);
    let overtime = program.add_row(..=limits.overtime as f64);
    for column in &choices {
        let timing = solve(problem, column.technician, &column.visits)?;
        let covers = column.visits.iter().copied().chain([problem.visits.len() + column.technician]);
        let mut uses: Vec<(Row, f64)> = covers.map(|row| (rows[row], 1.0)).collect();
        if timing.buffer > 0 {
            uses.push((buffer, timing.buffer as f64));
        }
        if timing.overtime > 0 {
            uses.push((overtime, timing.overtime as f64));
        }
        program.add_integer_column(price(timing.cost), 0.0..=1.0, uses);
    }
    let mut values: Vec<f64> = (0..choices.len()).map(|index| if index >= first { 1.0 } else { 0.0 }).collect();
    if limits.absent > 0 {
        // Serving one visit more is worth more than the dearest routes of all technicians together.
        let dearest = |technician| {
            let own = choices.iter().filter(move |column| column.technician == technician);
            own.map(|column| column.cost).max().unwrap_or(0)
        };
        let dear = price((0..problem.technicians.len()).map(dearest).sum()) + 1.0;
        let absent = program.add_row(..=limits.absent as f64);
        for (visit, row) in rows.iter().take(problem.visits.len()).enumerate() {
            program.add_integer_column(dear, 0.0..=1.0, [(*row, 1.0), (absent, 1.0)]);
            values.push(if start.iter().any(|route| route.contains(&visit)) { 0.0 } else { 1.0 });
        }
    }
    let mut model = program.try_optimise(Sense::Minimise).ok()?;
    quiet(&mut model)?;
    model.try_set_option("mip_rel_gap", 0.0).ok()?;
    model.try_set_option("mip_abs_gap", 0.0005).ok()?;
    model.try_set_option("mip_max_nodes", task.nodes).ok()?;
    if let Some(until) = task.until {
        model
            .try_set_option(
                "time_limit",
                until.saturating_duration_since(Instant::now()).as_secs_f64().max(0.01) * PATIENCE,
            )
            .ok()?;
    }
    model.try_set_solution(Some(&values), None, None, None).ok()?;
    let solved = interrupt::solve(model, task.cancel)?;
    if solved.primal_solution_status() != HighsSolutionStatus::Feasible {
        return None;
    }
    let mut plan = vec![Vec::new(); problem.technicians.len()];
    for (column, value) in choices.into_iter().zip(solved.get_solution().columns()) {
        if *value > 0.5 {
            plan[column.technician] = column.visits;
        }
    }
    Some((plan, solved.status() == HighsModelStatus::Optimal))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::small_day;
    use crate::day::Day;
    use crate::search::{Limits, Tuning, search};

    #[test]
    fn the_integer_step_rather_serves_a_visit_than_saves_money() {
        let day = small_day(3, 2);
        let problem = Problem::new(&day).expect("a valid day");
        let scope = Scope { buffer: true, overtime: true };
        let choices: Vec<Column> = (0..2)
            .flat_map(|technician| (0..6).map(move |visit| (technician, vec![visit])))
            .filter_map(|(technician, visits)| column(&problem, scope, technician, visits, None))
            .collect();
        assert!((0..2).all(|technician| choices.iter().any(|column| column.technician == technician)));
        let (nothing, cancel) = (vec![Vec::new(), Vec::new()], AtomicBool::new(false));
        let task = Task {
            problem: &problem,
            locked: vec![&[], &[]],
            plan: nothing.clone(),
            pool: Vec::new(),
            threads: 1,
            nodes: NODES,
            until: None,
            cancel: &cancel,
        };
        // Doing nothing costs nothing. Both technicians still get the one visit these routes have for them.
        let limits = Uses { cost: 0, buffer: 86_400, overtime: 600, absent: 6 };
        let (plan, finished) = choose(&task, choices, &nothing, &limits).expect("a plan");
        assert!(finished && plan.iter().all(|route| route.len() == 1), "{plan:?}");
    }

    /// A day whose bound is well below its best plan until the integer program is done, with that plan.
    fn hard() -> (Day, Vec<Vec<usize>>) {
        let day = Day::from_json(include_str!("../../../yardstick/days/t10-w2h-2.json")).expect("a valid day");
        let known: serde_json::Value =
            serde_json::from_str(include_str!("../../../yardstick/best.json")).expect("the best known plans");
        (day, serde_json::from_value(known["t10-w2h-2"]["routes"].clone()).expect("a plan"))
    }

    #[test]
    fn a_proof_that_is_cut_short_claims_no_more_than_it_knows() {
        let (day, best) = hard();
        let problem = Problem::new(&day).expect("a valid day");
        let cancel = AtomicBool::new(false);
        let price = |plan: &[Vec<usize>]| {
            cents(Uses::of(&problem, plan.iter().map(Vec::as_slice)).expect("a plan that holds").cost)
        };
        let generated = |plan: &Vec<Vec<usize>>, nodes| {
            let outcome = generate(&Task {
                problem: &problem,
                locked: vec![&[]; 10],
                plan: plan.clone(),
                pool: Vec::new(),
                threads: 2,
                nodes,
                until: None,
                cancel: &cancel,
            });
            (outcome.bound.expect("a bound"), price(outcome.plan.as_ref().unwrap_or(plan)))
        };
        // Without a node the integer programs stop before they are done, so that the plan is the best stays unproven.
        let (bound, cost) = generated(&best, 0);
        assert!(bound < cost && cost == price(&best), "{bound} {cost}");
        assert_eq!(generated(&best, NODES), (cost, cost));

        // A short search leaves a small gap to close.
        let limits = Limits { time: None, iterations: Some(1_000), threads: 1, seed: 1 };
        let start =
            search(&day, &problem, limits, Tuning { proof: 0.0, ..Tuning::default() }, &cancel).expect("a plan");
        assert!(price(&start.routes) > cost);
        assert_eq!(generated(&start.routes, NODES), (cost, cost));
    }

    #[test]
    fn a_cancelled_integer_program_is_not_finished() {
        let (day, _) = hard();
        let problem = Problem::new(&day).expect("a valid day");
        let scope = Scope { buffer: false, overtime: false };
        let plan: Vec<Vec<usize>> = day.technicians.iter().map(|technician| technician.route.clone()).collect();
        // Every route of one or two visits.
        let routes = (0..10).flat_map(|who| {
            let pairs =
                (0..40).flat_map(|one| (0..40).map(move |two| if one == two { vec![one] } else { vec![one, two] }));
            pairs.map(move |visits| (who, visits))
        });
        let choices: Vec<Column> =
            routes.filter_map(|(who, visits)| column(&problem, scope, who, visits, None)).collect();
        for told in [false, true] {
            let cancel = AtomicBool::new(told);
            let task = Task {
                problem: &problem,
                locked: vec![&[]; 10],
                plan: plan.clone(),
                pool: Vec::new(),
                threads: 1,
                nodes: NODES,
                until: None,
                cancel: &cancel,
            };
            let uses = Uses::of(&problem, plan.iter().map(Vec::as_slice)).expect("a plan");
            let chosen = choose(&task, cheapest(choices.clone()), &plan, &uses);
            assert_eq!(chosen.is_some_and(|(_, finished)| finished), !told);
        }
    }
}
