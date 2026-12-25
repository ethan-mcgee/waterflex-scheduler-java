//! The daily search: take a few neighboring runs of visits out of the plan and put each visit back where it fits best,
//! over and over, accepting a worse plan less and less often.
//!
//! The runs are the "strings" of Christiaens and Vanden Berghe's slack induction by string removals. A plan being
//! searched keeps every rule at every step: a visit that fits nowhere is left out, at a price above every other.

use crate::checker;
use crate::cost::{NUMERATORS_PER_CENT, cents};
use crate::day::{Day, Refused};
use crate::generate::{NODES, Task, Uses, generate};
use crate::plan::{Fits, Keys, Room, Route};
use crate::problem::Problem;
use crate::random::Random;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// When to stop, and how to run.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Limits {
    /// The time to search.
    pub time: Option<Duration>,
    /// Ends a search with a time limit once it has found no better plan for this long. A search cools down over its time,
    /// so it does that within this time, and again from the best plan as long as that helps.
    pub unimproved: Option<Duration>,
    /// The iterations each thread may do. With this and no time limit, the same day, seed and thread count always give
    /// the same plan.
    pub iterations: Option<u64>,
    /// Ends the search when it is certain that every plan leaves out visits, for when such a plan is of no use.
    pub complete: bool,
    /// The threads to search with; none counts as one.
    pub threads: usize,
    /// Which random numbers to use.
    pub seed: u64,
}

impl Limits {
    /// Refuses limits that would let a search run for ever.
    pub(crate) fn check(&self) -> Result<(), Refused> {
        if self.time.is_none() && self.iterations.is_none() {
            return Err(Refused("a search needs a time or an iteration limit".into()));
        }
        Ok(())
    }
}

/// How long a search still has, which can become longer when it finds a better plan.
pub(crate) struct Patience {
    limits: Limits,
    pub(crate) began: Instant,
    /// When the best plan was found.
    pub(crate) improved: Instant,
}

impl Patience {
    pub(crate) fn new(limits: Limits) -> Self {
        let now = Instant::now();
        Self { limits, began: now, improved: now }
    }

    /// The time to go on for, or `None` when there is no limit on it.
    pub(crate) fn left(&self) -> Option<Duration> {
        let left = |most: Option<Duration>, since: Instant| most.map(|most| most.saturating_sub(since.elapsed()));
        let time = left(self.limits.time, self.began)?;
        Some(left(self.limits.unimproved, self.improved).map_or(time, |quiet| quiet.min(time)))
    }

    /// Whether a search that has used up its first time can use what is left now.
    pub(crate) fn worthwhile(&self) -> bool {
        let first = self.limits.time.into_iter().chain(self.limits.unimproved).min();
        self.left().zip(first).is_some_and(|(left, first)| left > first / 20)
    }
}

/// Technicians with a route each; a technician may come up often.
pub type Routes = Vec<(usize, Vec<usize>)>;

/// What a search found.
#[derive(Debug, Clone)]
pub struct Found {
    /// Each technician's visits in order.
    pub routes: Vec<Vec<usize>>,
    /// The visits that fit nowhere.
    pub unassigned: Vec<usize>,
    /// The number of visits that every plan is known to leave out.
    pub fewest: usize,
    /// The plan's value.
    pub value: i128,
    /// The least whole cents that any plan can cost which leaves out no more visits and uses no more buffer and
    /// overtime than this one, or `None` when that was not worked out in the time.
    pub bound: Option<i64>,
    /// Iterations done, over all threads.
    pub iterations: u64,
    /// How long the search took to find this plan.
    pub after: Duration,
    /// Routes that were worth having, with their technicians. The fairness phase starts with them.
    pub pool: Routes,
}

impl Found {
    /// The plan with every time written out, or `None` when a route has no timing, which a search never returns.
    #[must_use]
    pub fn plan(&self, problem: &Problem) -> Option<checker::Plan> {
        checker::Plan::new(problem, self.routes.iter().map(Vec::as_slice))
    }
}

/// How the search moves. The defaults were chosen on part of the yardstick days, where doubling or halving any of them
/// changed little.
#[derive(Debug, Clone, Copy)]
pub struct Tuning {
    /// Visits taken out in an iteration, on average.
    pub removed: f64,
    /// The longest run taken from one route.
    pub longest: usize,
    /// How much worse a plan may be, at first and at the end, in cents.
    pub heat: (f64, f64),
    /// The chance to pass over a route that a visit could go to.
    pub blink: f64,
    /// Iterations between two exchanges of the threads' plans.
    pub round: u64,
    /// The share of the time kept for a lower bound and the best plan from all routes seen; 0 leaves both out.
    pub proof: f64,
}

impl Default for Tuning {
    fn default() -> Self {
        Self { removed: 8.0, longest: 10, heat: (1_000.0, 10.0), blink: 0.01, round: 2_000, proof: 0.5 }
    }
}

/// A whole plan.
#[derive(Debug, Clone)]
struct Plan {
    routes: Vec<Route>,
    /// The visits left out.
    absent: Vec<usize>,
    value: i128,
}

impl Plan {
    fn visits(&self) -> Vec<Vec<usize>> {
        self.routes.iter().map(|route| route.visits.clone()).collect()
    }

    fn uses(&self, problem: &Problem) -> Option<Uses> {
        Uses::of(problem, self.routes.iter().map(|route| route.visits.as_slice()))
    }
}

/// What every thread reads.
struct Setting<'a> {
    problem: &'a Problem,
    keys: Keys,
    /// Each technician's leading visits that stay.
    locked: Vec<usize>,
    /// The technicians who may do each visit.
    able: Vec<Vec<usize>>,
    /// The other visits, nearest first.
    near: Vec<Vec<usize>>,
    /// Minutes from the nearest start point.
    remote: Vec<i64>,
    tuning: Tuning,
}

/// Searches for the plan of least value, starting from the day's own routes.
///
/// # Errors
/// When the locked visits of a technician cannot be done, or no limit is given.
pub fn search(
    day: &Day,
    problem: &Problem,
    limits: Limits,
    tuning: Tuning,
    cancel: &AtomicBool,
) -> Result<Found, Refused> {
    limits.check()?;
    search_from(day, problem, limits, tuning, cancel, Vec::new())
}

/// The same with routes that an earlier search found worth having.
pub(crate) fn search_from(
    day: &Day,
    problem: &Problem,
    limits: Limits,
    tuning: Tuning,
    cancel: &AtomicBool,
    routes: Routes,
) -> Result<Found, Refused> {
    let setting = Setting::new(day, problem, tuning);
    let start = setting.start(day)?;
    let mut workers: Vec<Worker> =
        (0..limits.threads.max(1)).map(|index| Worker::new(&setting, &start, limits.seed, index)).collect();
    let mut proof = Proof { routes, complete: limits.complete, ..Proof::default() };
    let stages = if tuning.proof > 0.0 { stages(problem) } else { &[(1.0, 0.0)] };
    let (mut patience, mut least) = (Patience::new(limits), start.value);
    let mut look = |workers: &[Worker], patience: &mut Patience| {
        let best = workers.iter().map(|worker| worker.best.value).min();
        if let Some(best) = best.filter(|best| *best < least) {
            (least, patience.improved) = (best, Instant::now());
        }
    };
    loop {
        let limits = Limits { time: patience.left(), ..limits };
        let mut clock = Clock { began: Instant::now(), limits, kept: tuning.proof, proving: Duration::ZERO, cancel };
        for &(searched, proven) in stages {
            clock.search(&mut workers, searched, |workers| {
                look(workers, &mut patience);
                false
            });
            if proven > 0.0 && !clock.cancelled() {
                let began = Instant::now();
                proof.go_on(&setting, &mut workers, &Means::new(day, limits.threads, clock.until(proven), cancel));
                clock.proving += began.elapsed();
            }
            look(&workers, &mut patience);
            if proof.done {
                break;
            }
        }
        // A better plan, or a proof that ended early without settling the day, leaves time to search again from the best
        // plan.
        if proof.done || clock.cancelled() || limits.iterations.is_some() || !patience.worthwhile() {
            break;
        }
    }
    let iterations = workers.iter().map(|worker| worker.iterations).sum();
    let best = workers.into_iter().map(|worker| worker.best).min_by_key(|plan| plan.value).unwrap_or(start);
    Ok(Found {
        bound: best.uses(problem).and_then(|uses| proof.holds(&uses)),
        routes: best.routes.into_iter().map(|route| route.visits).collect(),
        unassigned: best.absent,
        fewest: proof.fewest,
        value: best.value,
        iterations,
        after: patience.improved - patience.began,
        pool: proof.routes,
    })
}

/// The answer to whether there is a plan that is wanted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Answer {
    /// This is one.
    Plan(Vec<Vec<usize>>),
    /// There is none.
    None,
    /// Neither was found out in the time.
    Unknown,
}

/// Whether there is a plan like this.
pub(crate) struct Question {
    /// What it may use, and the most it may cost.
    pub(crate) wanted: Uses,
    pub(crate) limits: Limits,
    /// Whether to spend all the time kept for a proof on it. If not, a small day gets a short proof and a large one none.
    pub(crate) thorough: bool,
}

/// Looks for such a plan, from the day's own routes, or for a proof that there is none. Without time for a proof
/// (`proof` in the tuning) it only searches. The routes in `pool` are tried too, and those this search found worth having
/// are left in it.
pub(crate) fn seek(
    day: &Day,
    problem: &Problem,
    question: &Question,
    tuning: Tuning,
    cancel: &AtomicBool,
    pool: &mut Routes,
) -> Answer {
    let Question { wanted, limits, thorough } = question;
    let setting = Setting::new(day, problem, tuning);
    let threads = limits.threads.max(1);
    let (stages, part): (Stages, _) = match thorough {
        true => (stages(problem), 1.0),
        false if problem.visits.len() <= SMALL => (&[(EARLY, 1.0), (1.0, 0.0)], EARLY),
        false => (&[(1.0, 0.0)], 0.0),
    };
    let kept = tuning.proof * part;
    let mut clock = Clock { began: Instant::now(), limits: *limits, kept, proving: Duration::ZERO, cancel };
    // When the locked visits alone break a limit there is nothing to search, but maybe something to prove.
    let start = setting.start(day).ok();
    let worker = |index| start.as_ref().map(|start| Worker::new(&setting, start, limits.seed, index));
    let mut workers: Vec<Worker> = (0..threads).filter_map(worker).collect();
    let fits = |plan: &Plan| plan.uses(problem).is_some_and(|uses| uses.within(wanted) && uses.cost <= wanted.cost);
    for &(searched, proven) in stages {
        if !workers.is_empty() {
            clock.search(&mut workers, searched, |workers| workers.iter().any(|worker| fits(&worker.best)));
        }
        workers.iter_mut().for_each(|worker| pool.append(&mut worker.pool));
        // The latest routes are the ones for the lowest limits.
        pool.drain(..pool.len().saturating_sub(POOL));
        if let Some(worker) = workers.iter().find(|worker| fits(&worker.best)) {
            return Answer::Plan(worker.best.visits());
        }
        if kept * proven <= 0.0 || clock.cancelled() {
            continue;
        }
        let began = Instant::now();
        let best = workers.iter().map(|worker| &worker.best).min_by_key(|plan| plan.value);
        let plan = best.map_or_else(|| vec![Vec::new(); problem.technicians.len()], Plan::visits);
        let means = Means::new(day, limits.threads, clock.until(proven), cancel);
        let outcome = generate(&means.task(problem, plan, Some(*wanted), std::mem::take(pool)));
        *pool = outcome.routes;
        clock.proving += began.elapsed();
        match outcome.plan {
            Some(plan) => return Answer::Plan(plan),
            None if outcome.none => return Answer::None,
            None => {}
        }
    }
    Answer::Unknown
}

/// The part of the search, and of the time kept for proofs, that comes before most of the search.
const EARLY: f64 = 0.15;
/// Short proofs are for days with up to this many visits. On the yardstick days with 40 they cost nothing and often tell
/// something, on those with 80 they only take time from the search.
const SMALL: usize = 50;

/// When to try a proof: the share of the search that comes before it, and the share of the time kept for proofs that it
/// may take.
type Stages = &'static [(f64, f64)];

fn stages(problem: &Problem) -> Stages {
    const ALL: Stages = &[(0.01, 0.01), (EARLY, EARLY), (1.0, 1.0)];
    if problem.visits.len() <= SMALL { ALL } else { &ALL[1..] }
}

/// What route generation has shown so far.
#[derive(Default)]
struct Proof {
    /// The bound in cents on every plan within these uses.
    bound: Option<i64>,
    uses: Uses,
    /// The visits that every plan leaves out at least.
    fewest: usize,
    /// Whether a plan that leaves out visits is of no use.
    complete: bool,
    /// Whether no plan is better, or none is of use.
    done: bool,
    /// The routes generated, for the next stage.
    routes: Vec<(usize, Vec<usize>)>,
}

impl Proof {
    /// The bound, if it is about a plan with these uses too. A better plan may use more buffer when it uses less
    /// overtime.
    fn holds(&self, uses: &Uses) -> Option<i64> {
        self.bound.filter(|_| uses.within(&self.uses))
    }

    /// Whether the bound leaves no better plan. With overtime, buffer or more visits left out than must be, there may be
    /// a dearer plan that is better, and the bound says nothing about those.
    fn settles(&self) -> bool {
        let least = Uses { absent: self.fewest, ..Uses::default() };
        self.uses.within(&least) && self.bound.is_some_and(|bound| cents(self.uses.cost) <= bound)
    }

    /// Bounds the best plan's cost, and gives the first worker a better plan when there is one.
    fn go_on(&mut self, setting: &Setting, workers: &mut [Worker], means: &Means) {
        let problem = setting.problem;
        let Some(best) = workers.iter().map(|worker| &worker.best).min_by_key(|plan| plan.value).cloned() else {
            return;
        };
        workers.iter_mut().for_each(|worker| self.routes.append(&mut worker.pool));
        let best = self.serve_more(setting, best, means);
        workers.iter_mut().for_each(|worker| worker.hopeful = best.absent.len() > self.fewest);
        if self.complete && self.fewest > 0 {
            self.done = true;
            return;
        }
        let outcome = generate(&means.task(problem, best.visits(), None, std::mem::take(&mut self.routes)));
        let earlier = best.uses(problem).and_then(|uses| self.holds(&uses));
        self.bound = outcome.bound.max(earlier);
        self.routes = outcome.routes;
        let cheaper = outcome.plan.and_then(|routes| setting.plan(routes)).filter(|plan| plan.value < best.value);
        let plan = cheaper.unwrap_or(best);
        let Some(uses) = plan.uses(problem) else { return };
        self.uses = uses;
        self.done = self.settles();
        if let Some(worker) = workers.first_mut() {
            worker.best.clone_from(&plan);
            worker.take(plan);
        }
    }

    /// Serves more of the visits that this plan leaves out, or finds out that every plan leaves out as many. To serve one
    /// more is worth more than anything else, so this comes before the cost.
    fn serve_more(&mut self, setting: &Setting, mut best: Plan, means: &Means) -> Plan {
        while best.absent.len() > self.fewest {
            let wanted = Uses { absent: best.absent.len() - 1, ..Uses::default() };
            let rules = setting.problem.only_rules();
            let outcome = generate(&means.task(&rules, best.visits(), Some(wanted), self.routes.clone()));
            if outcome.none {
                self.fewest = best.absent.len();
            }
            let Some(more) = outcome.plan.and_then(|routes| setting.plan(routes)) else { break };
            best = more;
        }
        best
    }
}

/// What route generation may use.
struct Means<'a> {
    /// Each technician's locked visits.
    locked: Vec<&'a [usize]>,
    threads: usize,
    until: Option<Instant>,
    cancel: &'a AtomicBool,
}

impl<'a> Means<'a> {
    fn new(day: &'a Day, threads: usize, until: Option<Instant>, cancel: &'a AtomicBool) -> Self {
        let locked = day.technicians.iter().map(|technician| &technician.route[..technician.locked]);
        Self { locked: locked.collect(), threads: threads.max(1), until, cancel }
    }

    fn task<'b>(&'b self, problem: &'b Problem, plan: Vec<Vec<usize>>, wanted: Option<Uses>, pool: Routes) -> Task<'b> {
        let &Self { ref locked, threads, until, cancel } = self;
        Task { problem, locked: locked.clone(), plan, wanted, pool, threads, nodes: NODES, until, cancel }
    }
}

/// The worker with the worst current plan goes on from the best plan found.
fn share(workers: &mut [Worker]) {
    if workers.len() < 2 {
        return;
    }
    let best = (0..workers.len()).min_by_key(|&index| workers[index].best.value).unwrap_or(0);
    let worst = (0..workers.len()).max_by_key(|&index| workers[index].current.value).unwrap_or(0);
    if workers[worst].current.value > workers[best].best.value {
        let plan = workers[best].best.clone();
        workers[worst].take(plan);
    }
}

/// The time and iterations of a search, without the time spent on proofs.
struct Clock<'a> {
    began: Instant,
    limits: Limits,
    /// The share of the time kept for proofs, and what they have used.
    kept: f64,
    proving: Duration,
    cancel: &'a AtomicBool,
}

impl Clock<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// The share of the search that is done.
    fn progress(&self, iteration: u64) -> f64 {
        let counted = self.limits.iterations.map_or(0.0, |most| iteration as f64 / most as f64);
        let timed = self.limits.time.map_or(0.0, |time| {
            (self.began.elapsed() - self.proving).as_secs_f64() / (time.as_secs_f64() * (1.0 - self.kept))
        });
        counted.max(timed).min(1.0)
    }

    /// When a proof has to end that may use this share of the time kept for proofs, on top of what is unused.
    fn until(&self, share: f64) -> Option<Instant> {
        let time = self.limits.time?;
        let end = self.began + time;
        Some(if share < 1.0 { (Instant::now() + time.mul_f64(self.kept * share)).min(end) } else { end })
    }

    /// Runs every worker until this share of the search is done, or `enough` of it is after a round.
    fn search(&self, workers: &mut [Worker], share: f64, mut enough: impl FnMut(&[Worker]) -> bool) {
        let round = workers.first().map_or(1, |worker| worker.setting.tuning.round.max(1));
        let most = self.limits.iterations.map(|most| (most as f64 * share) as u64);
        loop {
            let done = workers.first().map_or(0, |worker| worker.done);
            let length = most.map_or(round, |most| round.min(most.saturating_sub(done)));
            if length == 0 || self.cancelled() || self.progress(done) >= share || enough(workers) {
                break;
            }
            if let [only] = workers {
                only.run(length, share, self);
            } else {
                std::thread::scope(|scope| {
                    for worker in workers.iter_mut() {
                        scope.spawn(|| worker.run(length, share, self));
                    }
                });
            }
            workers.iter_mut().for_each(|worker| worker.done = done + length);
            crate::search::share(workers);
        }
    }
}

impl<'a> Setting<'a> {
    fn new(day: &Day, problem: &'a Problem, tuning: Tuning) -> Self {
        let (technicians, visits) = (problem.technicians.len(), problem.visits.len());
        let minutes = |from: usize, to: usize| {
            problem.onward(problem.place(from), to).map_or(i64::from(u32::MAX), |leg| i64::from(leg.minutes))
        };
        let near = (0..visits)
            .map(|visit| {
                let mut others: Vec<usize> = (0..visits).filter(|&other| other != visit).collect();
                others.sort_by_key(|&other| (minutes(visit, other) + minutes(other, visit), other));
                others
            })
            .collect();
        let able: Vec<Vec<usize>> = (0..visits)
            .map(|visit| (0..technicians).filter(|&technician| problem.qualified(technician, visit)).collect())
            .collect();
        let remote = (0..visits)
            .map(|visit| {
                let legs = able[visit].iter().filter_map(|&technician| problem.onward(technician, visit));
                legs.map(|leg| i64::from(leg.minutes)).min().unwrap_or(0)
            })
            .collect();
        let locked = day.technicians.iter().map(|technician| technician.locked).collect();
        Self { problem, keys: Keys::new(problem), locked, able, near, remote, tuning }
    }

    /// The day's own routes. Where one does not hold, all but its locked visits are taken out.
    fn start(&self, day: &Day) -> Result<Plan, Refused> {
        let problem = self.problem;
        let mut absent = vec![true; problem.visits.len()];
        let mut routes = Vec::with_capacity(day.technicians.len());
        for (index, technician) in day.technicians.iter().enumerate() {
            let mut route = Route::new(technician.route.clone());
            let able = |visits: &[usize]| visits.iter().all(|&visit| problem.qualified(index, visit));
            if !able(&route.visits) || !route.retime(problem, &self.keys, index) {
                route.visits.truncate(technician.locked);
                if !able(&route.visits) || !route.retime(problem, &self.keys, index) {
                    return Err(Refused(format!("technician {}: the locked visits cannot be done", technician.id)));
                }
            }
            route.visits.iter().for_each(|&visit| absent[visit] = false);
            routes.push(route);
        }
        let absent: Vec<usize> = (0..absent.len()).filter(|&visit| absent[visit]).collect();
        let value = self.value(&routes, &absent);
        Ok(Plan { routes, absent, value })
    }

    /// The plan with these routes, or `None` when one does not hold.
    fn plan(&self, routes: Vec<Vec<usize>>) -> Option<Plan> {
        let timed = |(index, visits)| {
            let mut route = Route::new(visits);
            route.retime(self.problem, &self.keys, index).then_some(route)
        };
        let routes = routes.into_iter().enumerate().map(timed).collect::<Option<Vec<_>>>()?;
        let served: HashSet<usize> = routes.iter().flat_map(|route| route.visits.iter().copied()).collect();
        let absent: Vec<usize> = (0..self.problem.visits.len()).filter(|visit| !served.contains(visit)).collect();
        let value = self.value(&routes, &absent);
        Some(Plan { routes, absent, value })
    }

    fn value(&self, routes: &[Route], absent: &[usize]) -> i128 {
        routes.iter().map(|route| route.value).sum::<i128>() + self.problem.weights.unassigned * absent.len() as i128
    }
}

/// One thread's search.
struct Worker<'a> {
    setting: &'a Setting<'a>,
    random: Random,
    current: Plan,
    best: Plan,
    /// The route of each visit, or `usize::MAX`.
    home: Vec<usize>,
    /// The routes changed in this iteration, as they were.
    before: Vec<(usize, Route)>,
    changed: Vec<bool>,
    out: Vec<usize>,
    fits: Fits,
    room: Room,
    /// How often each visit was left out, and whether a plan that leaves out fewer may still be found.
    missed: Vec<u64>,
    hopeful: bool,
    /// The routes of every plan gone on from, with their technicians, and their hashes.
    pool: Vec<(usize, Vec<usize>)>,
    pooled: HashSet<u64>,
    /// Iterations of the rounds behind it, and those really done.
    done: u64,
    iterations: u64,
}

/// The most routes a thread remembers.
const POOL: usize = 100_000;

const NOWHERE: usize = usize::MAX;

impl<'a> Worker<'a> {
    fn new(setting: &'a Setting<'a>, start: &Plan, seed: u64, index: usize) -> Self {
        let mut worker = Self {
            setting,
            random: Random::new(seed.wrapping_mul(1_000_003).wrapping_add(index as u64)),
            current: start.clone(),
            best: start.clone(),
            home: vec![NOWHERE; setting.problem.visits.len()],
            before: Vec::new(),
            changed: vec![false; start.routes.len()],
            out: Vec::new(),
            fits: Fits::new(16),
            room: Room::default(),
            missed: vec![0; setting.problem.visits.len()],
            hopeful: true,
            pool: Vec::new(),
            pooled: HashSet::new(),
            done: 0,
            iterations: 0,
        };
        worker.take(start.clone());
        worker
    }

    fn take(&mut self, plan: Plan) {
        self.home.fill(NOWHERE);
        for (index, route) in plan.routes.iter().enumerate() {
            route.visits.iter().for_each(|&visit| self.home[visit] = index);
        }
        self.current = plan;
    }

    /// Runs this many iterations, or fewer when `share` of the search is done.
    fn run(&mut self, length: u64, share: f64, clock: &Clock) {
        if self.setting.problem.visits.is_empty() {
            return;
        }
        let (hot, cold) = self.setting.tuning.heat;
        let mut heat = hot;
        for step in 0..length {
            if step % 32 == 0 {
                let progress = clock.progress(self.done + step);
                if clock.cancelled() || (clock.limits.time.is_some() && progress >= share) {
                    return;
                }
                heat = hot * (cold / hot).powf(progress) * NUMERATORS_PER_CENT as f64;
            }
            self.iterations += 1;
            // 1 - unit() is in (0, 1], so its logarithm is a number.
            let allowed = (-heat * (1.0 - self.random.unit()).ln()) as i128;
            self.iterate(allowed);
        }
    }

    /// One ruin and recreate. A plan more than `allowed` worse than the current one is undone.
    fn iterate(&mut self, allowed: i128) {
        self.out.clear();
        self.out.extend_from_slice(&self.current.absent);
        if self.ruin() {
            self.recreate();
            let value = self.setting.value(&self.current.routes, &self.out);
            let easier = self.leaves_out_easier();
            if value < self.current.value + allowed.max(1) || easier {
                self.current.value = value;
                std::mem::swap(&mut self.current.absent, &mut self.out);
                for (index, _) in self.before.drain(..) {
                    self.changed[index] = false;
                    let route = &self.current.routes[index];
                    if self.pool.len() < POOL && !route.visits.is_empty() && self.pooled.insert(route.hash) {
                        self.pool.push((index, route.visits.clone()));
                    }
                }
                if value < self.best.value {
                    self.best.clone_from(&self.current);
                }
                return;
            }
        }
        // Every visit that moved is in a route that changed, now or before.
        for (index, _) in &self.before {
            self.current.routes[*index].visits.iter().for_each(|&visit| self.home[visit] = NOWHERE);
        }
        for (index, route) in self.before.drain(..) {
            route.visits.iter().for_each(|&visit| self.home[visit] = index);
            self.current.routes[index] = route;
            self.changed[index] = false;
        }
    }

    /// Whether the plan leaves out visits that are easier to place than those the current plan leaves out: they were left
    /// out less often. Going on from such a plan, whatever it costs, is how a visit gets its place that only fits when
    /// others move first. The idea is that of the fleet minimization in the paper on string removals.
    fn leaves_out_easier(&mut self) -> bool {
        if self.out.is_empty() || !self.hopeful {
            return false;
        }
        self.out.iter().for_each(|&visit| self.missed[visit] += 1);
        let misses = |visits: &[usize]| visits.iter().map(|&visit| self.missed[visit]).sum::<u64>();
        self.out.len() <= self.current.absent.len() && misses(&self.out) < misses(&self.current.absent)
    }

    /// Remembers a route before its first change in an iteration.
    fn change(&mut self, index: usize) -> &mut Route {
        if !self.changed[index] {
            self.changed[index] = true;
            self.before.push((index, self.current.routes[index].clone()));
        }
        &mut self.current.routes[index]
    }

    /// Takes a run of visits out of each of a few routes near one visit. Returns false when what is left of a route has
    /// no timing, which roads that are longer than a detour can cause.
    fn ruin(&mut self) -> bool {
        let setting = self.setting;
        let tuning = &setting.tuning;
        let busy = self.current.routes.iter().filter(|route| !route.visits.is_empty()).count().max(1);
        let average = (setting.problem.visits.len() - self.current.absent.len()) as f64 / busy as f64;
        let longest = (tuning.longest as f64).min(average).max(1.0);
        let most = (4.0 * tuning.removed / (1.0 + longest) - 1.0).max(1.0);
        let strings = (1.0 + self.random.unit() * most) as usize;
        let seed = self.random.below(setting.problem.visits.len());
        let mut taken = 0;
        for &visit in std::iter::once(&seed).chain(&setting.near[seed]) {
            if taken == strings {
                break;
            }
            let index = self.home[visit];
            if index == NOWHERE || self.changed[index] {
                continue;
            }
            let locked = setting.locked[index];
            let route = &self.current.routes[index].visits;
            let Some(at) = route.iter().position(|&other| other == visit).filter(|&at| at >= locked) else { continue };
            let free = route.len() - locked;
            let length = ((1.0 + self.random.unit() * longest.min(free as f64)) as usize).min(free);
            // A run of this length that holds the visit; half the time it keeps some visits in its middle.
            let mut span = length;
            if length > 1 && self.random.unit() < 0.5 {
                while span < free && self.random.unit() < 0.5 {
                    span += 1;
                }
            }
            let (least, last) = ((at + 1).saturating_sub(span).max(locked), at.min(locked + free - span));
            let from = least + self.random.below(last - least + 1);
            let keep = span - length;
            let kept = from + if keep > 0 { self.random.below(length + 1) } else { 0 };
            let mut visits = std::mem::take(&mut self.change(index).visits);
            let mut position = 0..;
            visits.retain(|&visit| {
                let at = position.next().unwrap_or(0);
                let stays = at < from || at >= from + span || (at >= kept && at < kept + keep);
                if !stays {
                    self.out.push(visit);
                    self.home[visit] = NOWHERE;
                }
                stays
            });
            let route = &mut self.current.routes[index];
            route.visits = visits;
            if !route.retime(setting.problem, &setting.keys, index) {
                return false;
            }
            taken += 1;
        }
        true
    }

    /// Puts the visits that are out back, one by one, each where it adds least. What fits nowhere stays in `out`.
    fn recreate(&mut self) {
        let setting = self.setting;
        let problem = setting.problem;
        let mut out = std::mem::take(&mut self.out);
        self.random.shuffle(&mut out);
        match self.random.below(18) {
            0..4 => {}
            4..8 => out.sort_by_key(|&visit| setting.able[visit].len()),
            8..10 => out.sort_by_key(|&visit| -problem.visits[visit].seconds),
            10..12 => out.sort_by_key(|&visit| -setting.remote[visit]),
            12 => out.sort_by_key(|&visit| setting.remote[visit]),
            13..15 => out.sort_by_key(|&visit| problem.visits[visit].close - problem.visits[visit].open),
            15 => out.sort_by_key(|&visit| problem.visits[visit].open),
            _ => out.sort_by_key(|&visit| -problem.visits[visit].close),
        }
        out.retain(|&visit| {
            let mut best: Option<(i128, usize, usize)> = None;
            for &technician in &setting.able[visit] {
                if self.random.unit() < setting.tuning.blink {
                    continue;
                }
                let route = &self.current.routes[technician];
                let (locked, room) = (setting.locked[technician], &mut self.room);
                let key = setting.keys.question(route, visit);
                let fit = self.fits.answer(key, || route.fit(problem, technician, locked, visit, room));
                if let Some(fit) = fit
                    && best.is_none_or(|(added, ..)| fit.value - route.value < added)
                {
                    best = Some((fit.value - route.value, technician, fit.position));
                }
            }
            let Some((_, technician, position)) = best else { return true };
            let route = self.change(technician);
            let at = position.min(route.visits.len());
            route.visits.insert(at, visit);
            let holds = route.retime(problem, &setting.keys, technician);
            if holds {
                self.home[visit] = technician;
            } else {
                // Only the answer to another question can lead here; the route is timed as it was.
                route.visits.remove(at);
                route.retime(problem, &setting.keys, technician);
            }
            !holds
        });
        self.out = out;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CENT: i64 = NUMERATORS_PER_CENT;

    fn proof(bound: i64, uses: Uses) -> Proof {
        Proof { bound: Some(bound), uses, ..Proof::default() }
    }

    #[test]
    fn a_bound_is_kept_for_plans_that_use_no_more() {
        let uses = Uses { cost: 500 * CENT, buffer: 60, overtime: 30, absent: 1 };
        let proof = proof(400, uses);
        for less in [Uses { overtime: 0, ..uses }, Uses { buffer: 0, ..uses }, Uses { absent: 0, ..uses }, uses] {
            assert_eq!(proof.holds(&Uses { cost: 900 * CENT, ..less }), Some(400));
        }
        // Less overtime makes the first a better plan, but it is not one that the bound was worked out for.
        for more in
            [Uses { overtime: 0, buffer: 61, ..uses }, Uses { overtime: 31, ..uses }, Uses { absent: 2, ..uses }]
        {
            assert_eq!(proof.holds(&more), None);
        }
    }

    #[test]
    fn only_a_plan_that_just_costs_money_is_settled_by_its_cost() {
        let plain = Uses { cost: 500 * CENT, ..Uses::default() };
        assert!(proof(500, plain).settles() && !proof(499, plain).settles());
        assert!(!Proof { uses: plain, ..Proof::default() }.settles());
        for scarce in [Uses { buffer: 1, ..plain }, Uses { overtime: 1, ..plain }, Uses { absent: 1, ..plain }] {
            assert!(!proof(500, scarce).settles(), "{scarce:?}");
        }
    }
}
