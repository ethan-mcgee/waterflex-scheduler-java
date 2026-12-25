//! Made-up days for the tests, each from one number, so that a failure names the day that shows it.
#![allow(dead_code, reason = "each test file uses its own part")]

pub mod brute;

use engine::booking::Date;
use engine::checker::{Plan, check};
use engine::day::{ArrivalBuffer, Day, Leg, Lunch, LunchOrder, Rates, Span, Technician, VERSION, Visit};
use engine::problem::Problem;
use engine::search::{Found, Limits, Tuning, search};
use engine::timing::solve;
use std::sync::atomic::AtomicBool;

/// A plan from the search alone, without route generation, so that a short one leaves something to find. `None` when the
/// locked visits cannot be done.
pub fn searched(day: &Day, iterations: u64) -> Option<(Found, Plan)> {
    let problem = Problem::new(day).expect("a valid day");
    let limits = Limits { iterations: Some(iterations), seed: 1, ..Limits::default() };
    let tuning = Tuning { proof: 0.0, ..Tuning::default() };
    let found = search(day, &problem, limits, tuning, &AtomicBool::new(false)).ok()?;
    let plan = found.plan(&problem).expect("a timing for every route");
    assert_eq!(check(day, &plan), Ok(()), "{}", day.name);
    Some((found, plan))
}

/// SplitMix64: small, fast and the same everywhere.
pub struct Random(u64);

impl Random {
    pub fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x2545_F491_4F6C_DD1D))
    }
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        mixed ^ (mixed >> 31)
    }
    /// A number in `[0, below)`.
    pub fn below(&mut self, below: i64) -> i64 {
        i64::try_from(self.next() % below.unsigned_abs()).expect("below an i64")
    }
    pub fn index(&mut self, below: usize) -> usize {
        usize::try_from(self.next() % below as u64).expect("below a usize")
    }
    pub fn one_in(&mut self, chances: i64) -> bool {
        self.below(chances) == 0
    }
}

pub const RATES: Rates = Rates { regular_hourly: 300_000, overtime_hourly: 450_000, mileage_per_mile: 6_700 };

pub fn technician(id: usize, shift: Span) -> Technician {
    Technician {
        id: format!("t{id}"),
        shift,
        max_paid_minutes: (shift.end - shift.start) / 60,
        max_overtime_minutes: 0,
        services: vec!["s".into()],
        absences: Vec::new(),
        lunch: None,
        route: Vec::new(),
        locked: 0,
        regular_minutes: None,
        capacity: None,
    }
}

pub fn visit(id: usize, minutes: i64, open: i64, close: i64) -> Visit {
    Visit {
        id: format!("v{id}"),
        service: "s".into(),
        minutes,
        window: Span { start: open * 60, end: close * 60 },
        prize: None,
        load: None,
        starts_with: None,
    }
}

/// A short day on a minute grid, small enough to try every timing: one technician with time off in the middle, three
/// visits, and in some days a lunch, a buffer, overtime or a missing road.
pub fn grid_day(seed: u64) -> Day {
    let random = &mut Random::new(seed);
    let mut who = technician(0, Span { start: 0, end: 180 * 60 });
    who.max_overtime_minutes = random.below(31);
    who.max_paid_minutes = 60 + random.below(151);
    let split = !random.one_in(3);
    if split {
        who.absences.push(Span { start: 60 * 60, end: 90 * 60 });
    }
    if random.one_in(2) {
        let (from, to) = [(0, 60), (90, 180)][random.index(2)];
        let minutes = 5 + random.below(31);
        let earliest = from + random.below(to - from - minutes + 1);
        let end = earliest + minutes + random.below(to - earliest - minutes + 1);
        let order = if random.one_in(2) { LunchOrder::LunchThenDrive } else { LunchOrder::DriveThenLunch };
        who.lunch = Some(Lunch { window: Span { start: earliest * 60, end: end * 60 }, minutes, order });
    }
    who.route = vec![0, 1, 2];
    let mut visits = Vec::new();
    let mut around = random.below(40);
    for id in 0..3 {
        let open = (around - random.below(30)).max(0);
        visits.push(visit(id, 5 + random.below(26), open, open + 15 + random.below(76)));
        around += 20 + random.below(45);
    }
    let buffer = match random.below(3) {
        0 => None,
        1 => Some(ArrivalBuffer { percent: 25, min_minutes: 10, max_minutes: 30 }),
        _ => Some(ArrivalBuffer { percent: 50, min_minutes: 0, max_minutes: 240 }),
    };
    let mut leg = || {
        let (minutes, meters) = (random.below(16), random.below(3000));
        (!random.one_in(25)).then(|| Leg { minutes: small(minutes), meters: small(meters) })
    };
    let onward = (0..4).map(|_| (0..3).map(|_| leg()).collect()).collect();
    let homeward = (0..3).map(|_| vec![leg()]).collect();
    Day {
        version: VERSION,
        name: format!("grid-{seed}"),
        rates: RATES,
        arrival_buffer: buffer,
        technicians: vec![who],
        visits,
        onward,
        homeward,
    }
}

/// A [`grid_day`] without time off whose shift ends early, so that most trips come back in the overtime and many leave in
/// it as well.
pub fn evening_day(seed: u64) -> Day {
    let mut day = grid_day(seed);
    day.name = format!("evening-{seed}");
    let random = &mut Random::new(seed ^ 0xE7E);
    let who = &mut day.technicians[0];
    who.absences.clear();
    who.shift.end = (20 + random.below(60)) * 60;
    who.max_overtime_minutes = 60 + random.below(120);
    who.max_paid_minutes = 40 + random.below(110);
    who.lunch = who.lunch.filter(|lunch| lunch.window.end <= who.shift.end);
    day
}

/// A few technicians and six visits around a working day, with time off, a lunch in either order, a tight paid limit,
/// overtime, a buffer, a locked start or missing roads in a share of the days. Every time is on a whole minute.
pub fn small_day(seed: u64, technicians: usize) -> Day {
    let random = &mut Random::new(seed ^ 0x5A11);
    let mut team: Vec<Technician> = (0..technicians).map(|id| ruled(id, random)).collect();
    let visits: Vec<Visit> = (0..6)
        .map(|id| {
            let open = 450 + random.below(420);
            visit(id, 15 + random.below(90), open, open + 30 + random.below(180))
        })
        .collect();
    if random.one_in(6) {
        (team[0].route, team[0].locked) = (vec![0, 1], 1 + random.index(2));
    }
    let mut leg = || {
        // Some roads take longer than the way around them, or than the working day has room for.
        let minutes = if random.one_in(10) { 60 + random.below(120) } else { 3 + random.below(40) };
        let meters = minutes * 700 + random.below(3000);
        (!random.one_in(30)).then(|| Leg { minutes: small(minutes), meters: small(meters) })
    };
    let onward = (0..technicians + 6).map(|_| (0..6).map(|_| leg()).collect()).collect();
    let homeward = (0..6).map(|_| (0..technicians).map(|_| leg()).collect()).collect();
    Day {
        version: VERSION,
        name: format!("small-{seed}"),
        rates: RATES,
        arrival_buffer: random.one_in(2).then_some(ArrivalBuffer { percent: 25, min_minutes: 15, max_minutes: 60 }),
        technicians: team,
        visits,
        onward,
        homeward,
    }
}

/// A technician from 8:00 to 16:00 with a few rules of their own.
fn ruled(id: usize, random: &mut Random) -> Technician {
    let mut who = technician(id, Span { start: 480 * 60, end: 960 * 60 });
    if random.one_in(3) {
        who.max_paid_minutes = 150 + random.below(250);
    }
    if random.one_in(4) {
        who.max_overtime_minutes = 20 + random.below(60);
    }
    let off = random.one_in(3);
    if off {
        who.absences.push(Span { start: 700 * 60, end: (730 + random.below(60)) * 60 });
    }
    if random.one_in(2) {
        let (from, to) = if off { (600, 700) } else { (630, 810) };
        let minutes = 20 + random.below(41);
        let earliest = from + random.below(to - from - minutes + 1);
        let end = earliest + minutes + random.below(to - earliest - minutes + 1);
        let order = if random.one_in(2) { LunchOrder::LunchThenDrive } else { LunchOrder::DriveThenLunch };
        who.lunch = Some(Lunch { window: Span { start: earliest * 60, end: end * 60 }, minutes, order });
    }
    who
}

/// A working day of six technicians and thirty visits on a map, some technicians with lunch or time off.
pub fn town_day(seed: u64) -> Day {
    let random = &mut Random::new(seed ^ 0xDA11);
    let (crew, jobs) = (6, 30);
    let mut technicians = Vec::new();
    for id in 0..crew {
        let start = 420 + 30 * random.below(4);
        let mut who = technician(id, Span { start: start * 60, end: (start + 540) * 60 });
        if random.one_in(3) {
            who.max_paid_minutes = 300 + random.below(200);
        }
        if random.one_in(4) {
            who.max_overtime_minutes = 60;
        }
        if random.one_in(6) {
            who.absences.push(Span { start: (start + 200) * 60, end: (start + 290) * 60 });
        } else if random.one_in(2) {
            let order = if random.one_in(2) { LunchOrder::LunchThenDrive } else { LunchOrder::DriveThenLunch };
            who.lunch = Some(Lunch { window: Span { start: 630 * 60, end: 810 * 60 }, minutes: 30, order });
        }
        technicians.push(who);
    }
    let visits = (0..jobs)
        .map(|id| {
            let open = 480 + 60 * random.below(8);
            visit(id, 30 + 15 * random.below(5), open, open + 60 * (1 + random.below(4)))
        })
        .collect();
    let spots: Vec<(i64, i64)> = (0..crew + jobs).map(|_| (random.below(30), random.below(30))).collect();
    let mut leg = |from: usize, to: usize| {
        let across = (spots[from].0 - spots[to].0).abs() + (spots[from].1 - spots[to].1).abs();
        Some(Leg { minutes: small(4 + across * 2 / 3 + random.below(4)), meters: small(500 + across * 900) })
    };
    let onward = (0..crew + jobs).map(|from| (0..jobs).map(|to| leg(from, crew + to)).collect()).collect();
    let homeward = (0..jobs).map(|from| (0..crew).map(|to| leg(crew + from, to)).collect()).collect();
    Day {
        version: VERSION,
        name: format!("town-{seed}"),
        rates: RATES,
        arrival_buffer: random.one_in(2).then_some(ArrivalBuffer { percent: 25, min_minutes: 15, max_minutes: 60 }),
        technicians,
        visits,
        onward,
        homeward,
    }
}

/// A [`small_day`] to find windows in for its last visit: the others are in routes that hold, some of them only held
/// slots, or left out of the day when they fit nowhere. Some visits are for some of the technicians only.
pub fn booking_date(seed: u64) -> Date {
    let random = &mut Random::new(seed ^ 0xB00C);
    let mut day = small_day(seed, 2 + random.index(2));
    for who in &mut day.technicians {
        (who.max_overtime_minutes, who.locked) = (0, 0);
        who.route.clear();
        if !random.one_in(3) {
            who.services.push("rare".into());
        }
    }
    let hours = 1 + random.below(2);
    for visit in &mut day.visits {
        if random.one_in(4) {
            visit.service = "rare".into();
        }
    }
    let problem = Problem::new(&day).expect("a valid day");
    let mut placed = Vec::new();
    for visit in 0..5 {
        for _ in 0..8 {
            let who = random.index(day.technicians.len());
            let mut route = day.technicians[who].route.clone();
            route.insert(random.index(route.len() + 1), visit);
            if problem.qualified(who, visit) && solve(&problem, who, &route).is_some() {
                day.technicians[who].route = route;
                placed.push(visit);
                break;
            }
        }
    }
    let copies = 1 + random.index(4);
    let kept: Vec<usize> = placed.iter().copied().chain(std::iter::repeat_n(5, copies)).collect();
    let mut day = only(&day, &kept);
    for (copy, visit) in day.visits.iter_mut().enumerate().skip(placed.len()) {
        visit.id = format!("job-{copy}");
        visit.window = Span { start: 480 * 60, end: (480 + hours * 60) * 60 };
    }
    Date {
        copies,
        held: (0..placed.len()).filter(|_| random.one_in(4)).collect(),
        starts: (0..=8 - hours).map(|hour| (480 + hour * 60) * 60).collect(),
        detours: day.technicians.iter().map(|_| (!random.one_in(5)).then(|| random.below(3000))).collect(),
        day,
    }
}

/// The day with only these visits, in this order. A visit may come up more than once.
fn only(day: &Day, visits: &[usize]) -> Day {
    let crew = day.technicians.len();
    let places: Vec<usize> = (0..crew).chain(visits.iter().map(|visit| crew + visit)).collect();
    let mut left = day.clone();
    left.visits = visits.iter().map(|&visit| day.visits[visit].clone()).collect();
    for who in &mut left.technicians {
        let number = |visit: &usize| visits.iter().position(|other| other == visit).expect("a visit that is kept");
        who.route = who.route.iter().map(number).collect();
    }
    left.onward = places.iter().map(|&from| visits.iter().map(|&to| day.onward[from][to]).collect()).collect();
    left.homeward = visits.iter().map(|&visit| day.homeward[visit].clone()).collect();
    left
}

fn small(value: i64) -> u32 {
    u32::try_from(value).expect("a small number")
}
