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
use std::time::{Duration, Instant};

/// Routes added to the program for each technician in a round.
const ADDED: usize = 30;
/// The most routes the last integer step may choose from.
const CHOICES: usize = 20_000;
/// The parts of the gap within which an integer step looks for routes, one step after the other.
const SHARES: [f64; 3] = [0.1, 0.4, 1.0];
/// The part of the time left that an integer step may take: the solver does not look at the clock all the time.
const PATIENCE: f64 = 0.8;
/// What the solver may take for each route before it looks at the clock at all: 25 to 45 microseconds on a fast laptop.
const BLIND: Duration = Duration::from_micros(80);
/// Switches off the solver's probing, `kPresolveRuleProbing` in HiGHS 1.16.1. It tries out each route to see which others
/// that rules out, which takes longer than it saves here. Look the number up again when the solver is upgraded: another
/// rule in its place would only cost time.
const WITHOUT_PROBING: i32 = 1 << 15;
/// The most a visit or a technician may be priced at, about 90,000 dollars, so that what a route is worth stays far inside
/// the range. A price that is held lower can only weaken the bound.
pub(crate) const TOP: i64 = 1 << 52;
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
    /// The best plan known, or just a start when something is `wanted`.
    pub(crate) plan: Vec<Vec<usize>>,
    /// Any plan within these uses that costs at most this will do. Without it, a plan better than `plan` is looked for.
    pub(crate) wanted: Option<Uses>,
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
    /// A better plan, or the one that was wanted.
    pub(crate) plan: Option<Vec<Vec<usize>>>,
    /// Whether there is no plan like the one that was wanted.
    pub(crate) none: bool,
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
    let mut outcome = Outcome::default();
    if let Some(mut work) = Work::new(task) {
        // Running out of time ends either step early, and a solver that fails has proven nothing more. What is known by
        // then stands.
        if let Some(prices) = work.settle(&mut outcome) {
            work.combine(&prices, &mut outcome);
        }
        let routes = work.master.columns.into_iter();
        outcome.routes = routes.map(|column| (column.technician, column.visits)).collect();
    }
    outcome
}

/// A generation under way.
struct Work<'a> {
    task: &'a Task<'a>,
    /// What the best plan known costs and uses, or the plan that is wanted.
    known: Uses,
    scope: Scope,
    pricers: Vec<Pricer>,
    master: Master<'a>,
    store: Store,
    /// The best bound so far, and the one at the last prices, which is what the gap of a route is measured from.
    best: i64,
    last: i64,
}

impl<'a> Work<'a> {
    fn new(task: &'a Task<'a>) -> Option<Self> {
        let problem = task.problem;
        if !whole_minutes(problem) || problem.visits.is_empty() {
            return None;
        }
        let known = match task.wanted {
            Some(wanted) => wanted,
            None => Uses::of(problem, task.plan.iter().map(Vec::as_slice))?,
        };
        let scope = Scope { buffer: known.buffer > 0, overtime: known.overtime > 0 };
        let mut taken = vec![false; problem.visits.len()];
        task.locked.iter().copied().flatten().for_each(|&visit| taken[visit] = true);
        let pricers = (0..problem.technicians.len())
            .map(|technician| Pricer::new(problem, technician, task.locked[technician], &taken, scope))
            .collect::<Option<Vec<_>>>()?;
        let mut master = Master::new(problem, scope, &known, task.wanted.is_some())?;
        for (technician, route) in task.plan.iter().enumerate().filter(|(_, route)| !route.is_empty()) {
            master.add(technician, route.clone(), None).ok()?;
        }
        let store = Store::new(problem, scope, &task.pool);
        Some(Self { task, known, scope, pricers, master, store, best: i64::MIN, last: i64::MIN })
    }

    /// Whether the bound leaves nothing to look for.
    fn closed(&self) -> bool {
        match self.task.wanted {
            Some(_) => self.best > self.known.cost,
            None => cents(self.best) >= cents(self.known.cost),
        }
    }

    /// Adds routes to the program until none is worth more than it costs, and returns the prices at which that is so.
    /// Returns `None` when the bound settles the question first.
    fn settle(&mut self, outcome: &mut Outcome) -> Option<Prices> {
        let mut mode = Mode::Quick;
        loop {
            if self.task.over() {
                return None;
            }
            let prices = self.master.solve().ok()??;
            // Routes seen before cost nothing to look through, so pricing starts when they have no more to offer.
            let mut added = 0;
            for (technician, visits) in self.store.worth(&prices) {
                added += usize::from(self.master.add(technician, visits, None).ok()?);
            }
            if added > 0 {
                continue;
            }
            let found = self.task.price(&self.pricers, &prices, 0, mode, ADDED)?;
            if mode == Mode::Exact {
                let cheapest = found.iter().map(|routes| routes.first().map_or(0, |route| i128::from(route.reduced)));
                self.last = i64::try_from(prices.sum(&self.known) + cheapest.sum::<i128>()).ok()?;
                self.best = self.best.max(self.last);
                outcome.bound = Some(cents(self.best));
                if self.closed() {
                    outcome.none = self.task.wanted.is_some();
                    return None;
                }
            }
            for (technician, routes) in found.into_iter().enumerate() {
                for route in routes {
                    let least = Some((route.cost, route.overtime));
                    added += usize::from(self.master.add(technician, route.visits, least).ok()?);
                }
            }
            match (added, mode) {
                // Few new routes mean that the prices have settled, and only exact pricing gives a bound.
                (_, Mode::Quick) if added < self.pricers.len() => mode = Mode::Exact,
                (0, Mode::Exact) => return Some(prices),
                _ => {}
            }
        }
    }

    /// Every route that can be in a plan whose cost is within this part of the gap, or `None` when there are too many.
    /// With the buffer about, only those seen so far.
    fn choices(&self, prices: &Prices, share: f64) -> Option<Vec<Column>> {
        let gap = (self.known.cost.saturating_sub(self.last) as f64 * share) as i64 + 1;
        if self.scope.buffer {
            let seen = self.master.columns.iter().chain(&self.store.columns);
            return Some(seen.filter(|column| column.real && prices.reduced(column) < gap).cloned().collect());
        }
        let found = self.task.price(&self.pricers, prices, gap, Mode::Every, CHOICES)?;
        if found.iter().map(Vec::len).sum::<usize>() >= CHOICES {
            return None;
        }
        let routes = found.into_iter().enumerate();
        let routes = routes.flat_map(|(technician, routes)| routes.into_iter().map(move |route| (technician, route)));
        let problem = self.task.problem;
        Some(
            routes
                .filter_map(|(technician, route)| column(problem, self.scope, technician, route.visits, None))
                .collect(),
        )
    }

    /// Puts the best plan together. The most promising routes go first: each better plan narrows the gap, and with it
    /// the routes that still matter.
    fn combine(&mut self, prices: &Prices, outcome: &mut Outcome) {
        // Without buffer and overtime the last step has every route there is to choose from, so it is a proof.
        let strict = self.scope == (Scope { buffer: false, overtime: false });
        for share in SHARES {
            if self.task.over() || self.closed() {
                break;
            }
            let Some(choices) = self.choices(prices, share) else { break };
            let start = outcome.plan.as_ref().unwrap_or(&self.task.plan);
            let (plan, finished) = match choose(self.task, cheapest(choices), start, &self.known) {
                Choice::Plan { plan, finished } => (plan, finished),
                Choice::None if share < 1.0 => continue,
                Choice::None => {
                    outcome.none = strict;
                    break;
                }
                Choice::Unknown => break,
            };
            let better = Uses::of(self.task.problem, plan.iter().map(Vec::as_slice));
            let Some(better) = better.filter(|better| better.within(&self.known)) else { break };
            if self.task.wanted.is_some() {
                // The program allows for rounding, so the plan may cost a little too much.
                outcome.plan = (better.cost <= self.known.cost).then_some(plan);
                break;
            }
            if better.absent < self.known.absent || better.cost < self.known.cost {
                (self.known, outcome.plan) = (better, Some(plan));
            }
            if finished && share == 1.0 && strict {
                // Nothing outside the choices can be in a cheaper plan, so the best of them is the best there is. The
                // integer program is solved in floating point, so its last digits are given away.
                self.best = self.best.max(self.known.cost - NUMERATORS_PER_CENT / 1000);
                outcome.bound = Some(cents(self.best));
            }
        }
    }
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
    fn sum(&self, uses: &Uses) -> i128 {
        // A visit worth more than leaving it out costs would be left out.
        let absent: i128 = match uses.absent {
            0 => 0,
            _ => self.visits.iter().map(|worth| i128::from((self.absent - worth).min(0))).sum(),
        };
        let covered: i128 = self.visits.iter().chain(&self.technicians).copied().map(i128::from).sum();
        let limits =
            i128::from(self.overtime) * i128::from(uses.overtime) + i128::from(self.absent) * uses.absent as i128;
        covered + absent - limits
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
    /// The empty program for plans within these uses. With `any`, a visit may also stay uncovered at a price above every
    /// plan that is wanted, for when no plan is known.
    fn new(problem: &'a Problem, scope: Scope, uses: &Uses, any: bool) -> Option<Self> {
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
        if any {
            for &row in &rows[..problem.visits.len()] {
                start.add_column(price(uses.cost) + 1.0, 0.0.., [(row, 1.0)]);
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
            visits: visits.iter().map(|&dual| dual.clamp(0, TOP)).collect(),
            technicians: technicians.iter().map(|&dual| dual.clamp(-TOP, 0)).collect(),
            // A route may have hundreds of these minutes.
            overtime: limits[0].saturating_neg().clamp(0, TOP >> 7),
            absent: limits[1].saturating_neg().clamp(0, TOP),
        }))
    }
}

/// What an integer step came to.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Choice {
    /// A plan, and whether nothing better can be made of the routes.
    Plan { plan: Vec<Vec<usize>>, finished: bool },
    /// No plan that is wanted can be made of the routes.
    None,
    /// It stopped before it knew.
    Unknown,
}

/// The best plan from these routes within these uses, or any that costs at most `limits.cost` when one is wanted.
fn choose(task: &Task, choices: Vec<Column>, start: &[Vec<usize>], limits: &Uses) -> Choice {
    pick(task, choices, start, limits).unwrap_or(Choice::Unknown)
}

fn pick(task: &Task, mut choices: Vec<Column>, start: &[Vec<usize>], limits: &Uses) -> Option<Choice> {
    let problem = task.problem;
    let strict = Scope { buffer: limits.buffer > 0, overtime: limits.overtime > 0 };
    let given: HashSet<(usize, &[usize])> = start
        .iter()
        .enumerate()
        .filter(|(_, route)| !route.is_empty() && task.wanted.is_none())
        .map(|(who, route)| (who, route.as_slice()))
        .collect();
    choices.retain(|column| !given.contains(&(column.technician, column.visits.as_slice())));
    let first = choices.len();
    for &(technician, route) in &given {
        choices.push(column(problem, strict, technician, route.to_vec(), None)?);
    }
    choices[first..].sort_unstable_by_key(|column| column.technician);
    // There are visits to serve, and the solver has no answer for a program without columns.
    if choices.is_empty() && limits.absent == 0 {
        return Some(Choice::None);
    }
    // A step that has no time for more than its preparation would only end late.
    let preparation = BLIND * u32::try_from(choices.len()).ok()?;
    if task.until.is_some_and(|until| until.saturating_duration_since(Instant::now()) < preparation) {
        return None;
    }
    let mut program = ColProblem::default();
    let mut rows: Vec<Row> = problem.visits.iter().map(|_| program.add_row(1.0..=1.0)).collect();
    rows.extend(problem.technicians.iter().map(|_| program.add_row(..=1.0)));
    let buffer = program.add_row(..=limits.buffer as f64);
    let overtime = program.add_row(..=limits.overtime as f64);
    let most = match task.wanted {
        // A little more, so that rounding cannot rule out a plan; what is found is priced exactly afterwards.
        Some(wanted) => program.add_row(..=price(wanted.cost) + 0.001),
        None => program.add_row(..=f64::INFINITY),
    };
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
        uses.push((most, price(timing.cost)));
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
    // When any plan will do, the first one ends it.
    let (relative, absolute) = if task.wanted.is_some() { (f64::INFINITY, f64::INFINITY) } else { (0.0, 0.0005) };
    model.try_set_option("mip_rel_gap", relative).ok()?;
    model.try_set_option("mip_abs_gap", absolute).ok()?;
    model.try_set_option("mip_max_nodes", task.nodes).ok()?;
    model.try_set_option("presolve_rule_off", WITHOUT_PROBING).ok()?;
    if let Some(until) = task.until {
        model
            .try_set_option(
                "time_limit",
                until.saturating_duration_since(Instant::now()).as_secs_f64().max(0.01) * PATIENCE,
            )
            .ok()?;
    }
    if task.wanted.is_none() {
        model.try_set_solution(Some(&values), None, None, None).ok()?;
    }
    let solved = interrupt::solve(model, task.cancel)?;
    if solved.status() == HighsModelStatus::Infeasible {
        return Some(Choice::None);
    }
    // Read as a number, because the crate's own reading panics when the solver has not set it.
    if solved.int_info_value(c"primal_solution_status") != Ok(HighsSolutionStatus::Feasible as i64) {
        return None;
    }
    let mut plan = vec![Vec::new(); problem.technicians.len()];
    for (column, value) in choices.into_iter().zip(solved.get_solution().columns()) {
        if *value > 0.5 {
            plan[column.technician] = column.visits;
        }
    }
    Some(Choice::Plan { plan, finished: solved.status() == HighsModelStatus::Optimal })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::brute::every_plan;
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
            wanted: None,
            pool: Vec::new(),
            threads: 1,
            nodes: NODES,
            until: None,
            cancel: &cancel,
        };
        // Doing nothing costs nothing. Both technicians still get the one visit these routes have for them.
        let limits = Uses { cost: 0, buffer: 86_400, overtime: 600, absent: 6 };
        let Choice::Plan { plan, finished } = choose(&task, choices, &nothing, &limits) else { panic!("a plan") };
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
                wanted: None,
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
    fn nothing_can_be_made_of_no_routes() {
        let day = small_day(3, 2);
        let problem = Problem::new(&day).expect("a valid day");
        let (nothing, cancel) = (vec![Vec::new(), Vec::new()], AtomicBool::new(false));
        let wanted = Uses { cost: i64::MAX / 2, buffer: 86_400, overtime: 600, absent: 0 };
        let task = Task {
            problem: &problem,
            locked: vec![&[], &[]],
            plan: nothing.clone(),
            wanted: Some(wanted),
            pool: Vec::new(),
            threads: 1,
            nodes: NODES,
            until: None,
            cancel: &cancel,
        };
        assert_eq!(choose(&task, Vec::new(), &nothing, &wanted), Choice::None);
    }

    #[test]
    fn a_wanted_plan_is_found_or_there_is_none() {
        let cancel = AtomicBool::new(false);
        // Of each scope: plans wanted, found, proven not to exist, and neither.
        let mut tally = [[0; 4]; 3];
        for seed in 0..200 {
            let day = small_day(seed, 2 + seed as usize % 2);
            let problem = Problem::new(&day).expect("a valid day");
            let plans = every_plan(&day, &problem);
            for (scope, (buffer, overtime)) in [(0, 0), (1_800, 0), (0, 25)].into_iter().enumerate() {
                let allowed = plans.iter().filter(|plan| plan.buffer <= buffer && plan.overtime <= overtime);
                let least = allowed.map(|plan| plan.cost).min();
                // Just too little, just enough, room to spare, and far more than sums of prices could hold.
                let near = least.unwrap_or(50_000 * NUMERATORS_PER_CENT);
                for cost in [near - 1, near, near / 10 * 11, i64::MAX / 2] {
                    let wanted = Uses { cost, buffer, overtime, absent: 0 };
                    let outcome = generate(&Task {
                        problem: &problem,
                        locked: day.technicians.iter().map(|who| &who.route[..who.locked]).collect(),
                        plan: vec![Vec::new(); problem.technicians.len()],
                        wanted: Some(wanted),
                        pool: Vec::new(),
                        threads: 1,
                        nodes: NODES,
                        until: None,
                        cancel: &cancel,
                    });
                    let exists = least.is_some_and(|least| least <= cost);
                    let name = format!("{} with {wanted:?}, the least being {least:?}", day.name);
                    if let Some(plan) = &outcome.plan {
                        let uses = Uses::of(&problem, plan.iter().map(Vec::as_slice)).expect("a plan that holds");
                        assert!(exists && uses.within(&wanted) && uses.cost <= cost, "{name}: found {uses:?}");
                    }
                    assert!(!(outcome.none && exists), "{name}: said there is none");
                    let kind = if outcome.plan.is_some() { 1 } else { 2 + usize::from(!outcome.none) };
                    tally[scope][0] += 1;
                    tally[scope][kind] += 1;
                }
            }
        }
        eprintln!("{tally:?}");
        let [strict, buffer, overtime] = tally;
        assert!(strict[3] < 10, "{tally:?}");
        assert!([buffer, overtime].iter().all(|scope| scope[1] > 50 && scope[2] > 50), "{tally:?}");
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
                wanted: None,
                pool: Vec::new(),
                threads: 1,
                nodes: NODES,
                until: None,
                cancel: &cancel,
            };
            let uses = Uses::of(&problem, plan.iter().map(Vec::as_slice)).expect("a plan");
            let chosen = choose(&task, cheapest(choices.clone()), &plan, &uses);
            assert_eq!(matches!(chosen, Choice::Plan { finished: true, .. }), !told);
        }
    }
}
