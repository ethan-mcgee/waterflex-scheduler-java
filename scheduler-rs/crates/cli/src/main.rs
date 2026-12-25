//! Runs the engine on day files.
//!
//! `scheduler-cli speed <seconds> <day.json> <routes.json>` times every route of the routes file over and over: a list of
//! `[technician, [visit, ...]]`. It prints exact timings per second, the same with the constant-time bound in front, and
//! a sum of the costs that another engine can be compared on.
//!
//! `scheduler-cli yardstick <folder> <seconds> <threads> <seeds> <at once> [name=value ...]` searches every yardstick day
//! from its booked plan and prints how far each plan is above the best known one. `name=value` changes the search's
//! tuning: `removed`, `longest`, `hot`, `cold`, `blink`, `round` or `proof`. `only` picks the days whose name holds a
//! text, and `iterations` stops each thread after that many instead of after the time, so that a run repeats exactly.
//!
//! `scheduler-cli fairness <folder> <days.jsonl> <cost seconds> <fairness seconds> <threads> <at once>` runs the cost
//! search and then the fairness phase. Each line has a yardstick `day` and the most cents a fairer plan may cost as its
//! `ceiling`; without one that is 2% above the cost found.
//!
//! `scheduler-cli repairs <folder> <seconds> <threads> <repairs> <at once> [name=value ...]` gives technicians of every
//! yardstick day time off and plans the day again, this many times for each day. `off` is the number of technicians,
//! otherwise 1, and `proof`, `seed` and `only` are the share of the time for proofs, the random numbers and the days.
//!
//! `scheduler-cli booking <folder> <at once> [name=value ...]` takes visits out of the booked plan of every yardstick day,
//! one at a time, and looks for windows to book each again. It prints how many windows have a place in the day as it
//! stands and after moving other visits, what the places cost in all, and how long both passes took. `technicians`,
//! `moves`, `kept` and `arrangements` change the reach, `every` takes only one visit in so many, `hours` is the length of
//! the windows and `only` picks the days.
//!
//! `scheduler-cli train <folder> <text>` works through the yardstick days whose name holds the text, for the profile that
//! `pgo.sh` builds with. It does the same work every time.

use engine::booking::{self, Date, Reach};
use engine::checker::check;
use engine::cost::cents;
use engine::day::{ArrivalBuffer, Day, Lunch, LunchOrder, Span};
use engine::fairness::{Share, busiest, fair};
use engine::problem::Problem;
use engine::replan::{in_progress, with_absence};
use engine::search::{Limits, Tuning, search};
use engine::segment::{Bound, bound_route};
use engine::timing::{Timing, solve};
use std::hint::black_box;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

type Route = (usize, Vec<usize>);

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let result = match arguments.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["speed", seconds, day, routes] => speed(seconds, day, routes),
        ["yardstick", folder, seconds, threads, seeds, at_once, tuning @ ..] => {
            yardstick(folder, seconds, threads, seeds, at_once, tuning)
        }
        ["fairness", folder, days, cost, seconds, threads, at_once] => {
            fairness(folder, days, [cost, seconds], threads, at_once)
        }
        ["repairs", folder, seconds, threads, cases, at_once, changes @ ..] => {
            repairs(folder, seconds, [threads, cases, at_once], changes)
        }
        ["booking", folder, at_once, changes @ ..] => book(folder, at_once, changes),
        ["train", folder, part] => train(folder, part),
        _ => Err("usage: scheduler-cli speed <seconds> <day.json> <routes.json>\n       scheduler-cli yardstick <folder> <seconds> <threads> <seeds> <at once> [name=value ...]\n       scheduler-cli fairness <folder> <days.jsonl> <cost seconds> <fairness seconds> <threads> <at once>\n       scheduler-cli repairs <folder> <seconds> <threads> <repairs> <at once> [name=value ...]\n       scheduler-cli booking <folder> <at once> [name=value ...]\n       scheduler-cli train <folder> <text>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn read(path: &str) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|error| format!("{path}: {error}"))
}

/// How often `time` runs over the routes in a second, after a tenth of the time to warm up.
fn rate(routes: &[Route], length: Duration, mut time: impl FnMut(&Route)) -> f64 {
    let mut pass = |length: Duration| {
        let (began, mut done) = (Instant::now(), 0_usize);
        while began.elapsed() < length {
            routes.iter().for_each(&mut time);
            done += routes.len();
        }
        done as f64 / began.elapsed().as_secs_f64()
    };
    pass(length / 10);
    pass(length)
}

fn speed(seconds: &str, day: &str, routes: &str) -> Result<(), String> {
    let length = seconds.parse().map(Duration::from_secs_f64).map_err(|error| format!("{seconds}: {error}"))?;
    let day = Day::from_json(&read(day)?).map_err(|error| format!("{day}: {error}"))?;
    let problem = Problem::new(&day).map_err(|error| error.to_string())?;
    let routes: Vec<Route> = serde_json::from_str(&read(routes)?).map_err(|error| format!("{routes}: {error}"))?;
    let (technicians, visits) = (problem.technicians.len(), problem.visits.len());
    if routes.is_empty()
        || routes.iter().any(|(who, route)| *who >= technicians || route.iter().any(|&visit| visit >= visits))
    {
        return Err("the routes are not of this day".into());
    }
    let (mut holding, mut costs, mut rejected) = (0, 0_i128, 0);
    for (who, route) in &routes {
        if let Some(timing) = solve(&problem, *who, route) {
            holding += 1;
            costs += i128::from(timing.cost);
        }
        rejected += i32::from(bound_route(&problem, *who, route) == Bound::Hopeless);
    }
    let exact = rate(&routes, length, |(who, route)| {
        black_box(solve(&problem, *who, route));
    });
    let bounded = rate(&routes, length, |(who, route)| {
        if bound_route(&problem, *who, route) != Bound::Hopeless {
            black_box(solve(&problem, *who, route));
        }
    });
    println!(
        "{{\"day\":\"{}\",\"routes\":{},\"holding\":{holding},\"rejected\":{rejected},\"costs\":\"{costs}\",\"exact\":{exact:.0},\"bounded\":{bounded:.0}}}",
        day.name,
        routes.len()
    );
    Ok(())
}

fn number<T: std::str::FromStr>(name: &str, text: &str) -> Result<T, String> {
    text.parse().map_err(|_| format!("{name}: {text} is not a number it can be"))
}

/// Searches one yardstick day and returns a line of JSON.
fn measure(day: &Day, (best, bound): (i64, i64), limits: Limits, tuning: Tuning) -> Result<String, String> {
    let named = |error: &dyn std::fmt::Display| format!("{}: {error}", day.name);
    let problem = Problem::new(day).map_err(|error| named(&error))?;
    let began = Instant::now();
    let found = search(day, &problem, limits, tuning, &AtomicBool::new(false)).map_err(|error| named(&error))?;
    let took = began.elapsed().as_secs_f64();
    let plan = found.plan(&problem).ok_or_else(|| named(&"a route without a timing"))?;
    check(day, &plan).map_err(|broken| named(&broken.join("; ")))?;
    if plan.unassigned.is_empty() && plan.cost_cents < bound {
        return Err(named(&format!("{} cents is below the proven bound of {bound}", plan.cost_cents)));
    }
    if found.bound.is_some_and(|least| least > best.min(plan.cost_cents)) {
        return Err(named(&format!("a bound of {:?} is above a plan of {}", found.bound, best.min(plan.cost_cents))));
    }
    let least = found.bound.map_or("null".to_string(), |least| least.to_string());
    Ok(format!(
        "{{\"day\":\"{}\",\"seed\":{},\"cents\":{},\"best\":{best},\"bound\":{least},\"proven\":{bound},\"seconds\":{took:.3},\"unassigned\":{},\"buffer\":{},\"iterations\":{},\"routes\":{:?}}}",
        day.name,
        limits.seed,
        plan.cost_cents,
        plan.unassigned.len(),
        plan.buffer_seconds,
        found.iterations,
        found.routes
    ))
}

fn yardstick(
    folder: &str,
    seconds: &str,
    threads: &str,
    seeds: &str,
    at_once: &str,
    changes: &[&str],
) -> Result<(), String> {
    let (mut time, mut iterations) = (Some(Duration::from_secs_f64(number("seconds", seconds)?)), None);
    let (threads, seeds, at_once) = (number("threads", threads)?, number("seeds", seeds)?, number("at once", at_once)?);
    let (mut tuning, mut only) = (Tuning::default(), "");
    for change in changes {
        let (name, value) = change.split_once('=').ok_or_else(|| format!("{change} is not name=value"))?;
        match name {
            "removed" => tuning.removed = number(name, value)?,
            "longest" => tuning.longest = number(name, value)?,
            "hot" => tuning.heat.0 = number(name, value)?,
            "cold" => tuning.heat.1 = number(name, value)?,
            "blink" => tuning.blink = number(name, value)?,
            "round" => tuning.round = number(name, value)?,
            "proof" => tuning.proof = number(name, value)?,
            "iterations" => (time, iterations) = (None, Some(number(name, value)?)),
            "only" => only = value,
            _ => return Err(format!("there is no {name} to change")),
        }
    }
    let known: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(&read(&format!("{folder}/best.json"))?).map_err(|error| format!("best.json: {error}"))?;
    let mut jobs = Vec::new();
    for (name, best) in known.iter().filter(|(name, _)| name.contains(only)) {
        let day = Day::from_json(&read(&format!("{folder}/days/{name}.json"))?)
            .map_err(|error| format!("{name}: {error}"))?;
        let known = |field: &str| best[field].as_i64().ok_or_else(|| format!("{name} has no {field}"));
        let known = (known("bestCents")?, known("boundCents")?);
        jobs.extend((0..seeds).map(|seed| (day.clone(), known, seed)));
    }
    at_the_same_time(at_once, &jobs, |(day, known, seed)| {
        measure(day, *known, Limits { time, iterations, threads, seed: *seed, ..Limits::default() }, tuning)
    })
}

/// Prints the line of every job, this many jobs at a time.
fn at_the_same_time<Job: Sync>(
    at_once: usize,
    jobs: &[Job],
    run: impl Fn(&Job) -> Result<String, String> + Sync,
) -> Result<(), String> {
    let next = AtomicUsize::new(0);
    let failed = AtomicBool::new(false);
    std::thread::scope(|scope| {
        for _ in 0..at_once {
            scope.spawn(|| {
                while let Some(job) = jobs.get(next.fetch_add(1, Ordering::Relaxed)) {
                    match run(job) {
                        Ok(line) => println!("{line}"),
                        Err(message) => {
                            failed.store(true, Ordering::Relaxed);
                            eprintln!("{message}");
                        }
                    }
                }
            });
        }
    });
    if failed.load(Ordering::Relaxed) { Err("not every day was searched".into()) } else { Ok(()) }
}

/// The cheapest order of these visits that is worth more than `best`, which already serves them all.
fn cheapest_order(
    problem: &Problem,
    who: usize,
    order: &mut Vec<usize>,
    left: &mut Vec<usize>,
    best: Timing,
) -> Timing {
    if left.is_empty() {
        return solve(problem, who, order).filter(|timing| timing.value < best.value).unwrap_or(best);
    }
    let mut best = best;
    for index in 0..left.len() {
        let visit = left.swap_remove(index);
        order.push(visit);
        // A route that does not hold does not hold with more visits either.
        if solve(problem, who, order).is_some() {
            best = cheapest_order(problem, who, order, left, best);
        }
        order.pop();
        left.push(visit);
        let last = left.len() - 1;
        left.swap(index, last);
    }
    best
}

/// What a plan costs, how busy its technicians are, and what it wastes on routes that are not in their cheapest order.
fn describe(problem: &Problem, routes: &[Vec<usize>]) -> Option<String> {
    let (mut cost, mut wasted, mut longer) = (0, 0, 0);
    let mut paid = Vec::new();
    for (who, route) in routes.iter().enumerate() {
        let timing = solve(problem, who, route)?;
        let least = cheapest_order(problem, who, &mut Vec::new(), &mut route.clone(), timing.clone()).cost;
        cost += timing.cost;
        wasted += timing.cost - least;
        longer += i32::from(cents(timing.cost - least) > 0);
        if problem.technicians[who].counted {
            paid.push(timing.paid);
        }
    }
    let share = busiest(problem, routes)?;
    let range = paid.iter().max()? - paid.iter().min()?;
    Some(format!(
        "{{\"cents\":{},\"busiest\":{:.4},\"paidRange\":{range},\"wastedCents\":{},\"longerRoutes\":{longer},\"routes\":{}}}",
        cents(cost),
        share.paid as f64 / share.capacity as f64,
        cents(wasted),
        routes.iter().filter(|route| !route.is_empty()).count()
    ))
}

fn fairness(folder: &str, days: &str, seconds: [&str; 2], threads: &str, at_once: &str) -> Result<(), String> {
    let time = |seconds| number("seconds", seconds).map(|seconds| Some(Duration::from_secs_f64(seconds)));
    let (cost, fairness) = (time(seconds[0])?, time(seconds[1])?);
    let (threads, at_once) = (number("threads", threads)?, number("at once", at_once)?);
    let text = read(days)?;
    let jobs: Vec<&str> = text.lines().collect();
    at_the_same_time(at_once, &jobs, |line| {
        let row: serde_json::Value = serde_json::from_str(line).map_err(|error| format!("{days}: {error}"))?;
        let name = row["day"].as_str().ok_or("a line has no day")?;
        let named = |error: &dyn std::fmt::Display| format!("{name}: {error}");
        let day = Day::from_json(&read(&format!("{folder}/days/{name}.json"))?).map_err(|error| named(&error))?;
        let problem = Problem::new(&day).map_err(|error| named(&error))?;
        let (never, tuning) = (AtomicBool::new(false), Tuning::default());
        let limits = |time| Limits { time, threads, ..Limits::default() };
        let found = search(&day, &problem, limits(cost), tuning, &never).map_err(|error| named(&error))?;
        let reference = found.plan(&problem).ok_or_else(|| named(&"a route without a timing"))?.cost_cents;
        let ceiling = match row.get("ceiling") {
            Some(ceiling) => ceiling.as_i64().ok_or_else(|| named(&"the ceiling is not a number of cents"))?,
            None => reference * 102 / 100,
        };
        let began = Instant::now();
        let result = fair(&day, &problem, &found, ceiling, limits(fairness), tuning, &never)
            .map_err(|error| named(&error))?
            .ok_or_else(|| named(&"nothing to do"))?;
        let took = began.elapsed().as_secs_f64();
        let plan = result.found.plan(&problem).ok_or_else(|| named(&"a route without a timing"))?;
        check(&day, &plan).map_err(|broken| named(&broken.join("; ")))?;
        if plan.cost_cents > ceiling {
            return Err(named(&format!("{} cents is above the ceiling of {ceiling}", plan.cost_cents)));
        }
        let about = |plan: &[Vec<usize>]| describe(&problem, plan).ok_or_else(|| named(&"a route does not hold"));
        let share = |share: Share| share.paid as f64 / share.capacity as f64;
        Ok(format!(
            "{{\"day\":\"{name}\",\"ceiling\":{ceiling},\"seconds\":{took:.3},\"least\":{:.4},\"fairest\":{},\"bound\":{},\"capacities\":{:?},\"reference\":{},\"fair\":{}}}",
            share(result.least),
            result.least == result.busiest,
            result.found.bound.map_or("null".to_string(), |bound| bound.to_string()),
            problem.technicians.iter().map(|who| if who.counted { who.capacity } else { 0 }).collect::<Vec<_>>(),
            about(&found.routes)?,
            about(&result.found.routes)?
        ))
    })
}

/// The day with rules that the yardstick days do not have: time off, lunch on arrival, overtime, paid limits.
fn ruled(mut day: Day) -> Result<Day, String> {
    for index in 0..day.technicians.len() {
        let who = &mut day.technicians[index];
        let at = |minutes: i64| who.shift.start + minutes * 60;
        let (off, noon) = (Span { start: at(300), end: at(390) }, Span { start: at(180), end: at(300) });
        if index % 4 == 0 {
            who.max_overtime_minutes = 60;
        }
        if index % 5 == 0 {
            who.max_paid_minutes = 420;
        }
        match index % 3 {
            0 => day = with_absence(&day, index, off).map_err(|error| error.to_string())?,
            1 => who.lunch = Some(Lunch { window: noon, minutes: 30, order: LunchOrder::DriveThenLunch }),
            _ => {}
        }
    }
    day.arrival_buffer.get_or_insert(ArrivalBuffer { percent: 25, min_minutes: 15, max_minutes: 60 });
    Ok(day)
}

/// What a service does with a day: book some of its visits, plan it, make it fair, and plan the rest of it again three
/// hours into it.
fn work(day: &Day) -> Result<(), String> {
    let named = |error: &dyn std::fmt::Display| format!("{}: {error}", day.name);
    let dates = (0..day.visits.len()).filter_map(|visit| to_book(day, visit, 2, 4).transpose());
    let dates = dates.collect::<Result<Vec<Date>, String>>()?;
    let found = booking::search(&dates, Reach::default(), || false).map_err(|error| named(&error))?;
    booking::offer(&dates, &found, 4).map_err(|error| named(&error))?;
    let problem = Problem::new(day).map_err(|error| named(&error))?;
    let never = AtomicBool::new(false);
    let limits = Limits { iterations: Some(20_000), ..Limits::default() };
    let searching = Tuning { proof: 0.0, ..Tuning::default() };
    let found = search(day, &problem, limits, searching, &never).map_err(|error| named(&error))?;
    let plan = found.plan(&problem).ok_or_else(|| named(&"a route without a timing"))?;
    check(day, &plan).map_err(|broken| named(&broken.join("; ")))?;
    // Proofs take long on large days and spend that time in the solver, which has no profile.
    if day.technicians.len() <= 5 {
        let proving = Tuning::default();
        let found = search(day, &problem, limits, proving, &never).map_err(|error| named(&error))?;
        fair(day, &problem, &found, plan.cost_cents * 102 / 100, limits, proving, &never)
            .map_err(|error| named(&error))?;
    }
    let now = day.technicians[0].shift.start + 3 * 3_600;
    let later = in_progress(day, &plan, now).map_err(|error| named(&error))?;
    let problem = Problem::new(&later).map_err(|error| named(&error))?;
    search(&later, &problem, limits, searching, &never).map_err(|error| named(&error))?;
    Ok(())
}

/// Time off for one technician, different for every case: the whole day, half of it, or a few hours of it.
fn time_off(day: &Day, case: u64) -> (usize, Span) {
    let mut mixed = (case + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ day.visits.len() as u64;
    let mut below = |below: u64| {
        mixed = (mixed ^ (mixed >> 29)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        (mixed ^ (mixed >> 32)) % below
    };
    let who = below(day.technicians.len() as u64) as usize;
    let shift = day.technicians[who].shift;
    let half = shift.start + (shift.end - shift.start) / 7200 * 3600;
    let off = match below(4) {
        0 => shift,
        1 => Span { start: shift.start, end: half },
        2 => Span { start: half, end: shift.end },
        _ => {
            let start = shift.start + below(((shift.end - shift.start) / 3600 - 2) as u64) as i64 * 3600;
            Span { start, end: start + 3600 * (2 + below(2) as i64) }
        }
    };
    (who, off)
}

/// Gives technicians of the yardstick days time off and plans each day again.
fn repairs(folder: &str, seconds: &str, counts: [&str; 3], changes: &[&str]) -> Result<(), String> {
    let time = Some(Duration::from_secs_f64(number("seconds", seconds)?));
    let [threads, cases, at_once] = counts;
    let (threads, cases, at_once) = (number("threads", threads)?, number("cases", cases)?, number("at once", at_once)?);
    let (mut tuning, mut only, mut seed, mut off) = (Tuning::default(), "", 0, 1);
    for change in changes {
        let (name, value) = change.split_once('=').ok_or_else(|| format!("{change} is not name=value"))?;
        match name {
            "proof" => tuning.proof = number(name, value)?,
            "seed" => seed = number(name, value)?,
            "off" => off = number(name, value)?,
            "only" => only = value,
            _ => return Err(format!("there is no {name} to change")),
        }
    }
    let mut jobs = Vec::new();
    for day in days(folder, only)? {
        jobs.extend((0..cases).map(|case| (day.clone(), case)));
    }
    at_the_same_time(at_once, &jobs, |(day, case)| {
        let named = |error: &dyn std::fmt::Display| format!("{} {case}: {error}", day.name);
        let mut changed = day.clone();
        for another in 0..off {
            let (who, span) = time_off(day, case + another * 1_000);
            changed = with_absence(&changed, who, span).map_err(|error| named(&error))?;
        }
        let problem = Problem::new(&changed).map_err(|error| named(&error))?;
        let limits = Limits { time, threads, seed, complete: true, ..Limits::default() };
        let began = Instant::now();
        let found =
            search(&changed, &problem, limits, tuning, &AtomicBool::new(false)).map_err(|error| named(&error))?;
        let took = began.elapsed().as_secs_f64();
        let plan = found.plan(&problem).ok_or_else(|| named(&"a route without a timing"))?;
        check(&changed, &plan).map_err(|broken| named(&broken.join("; ")))?;
        Ok(format!(
            "{{\"day\":\"{}\",\"case\":{case},\"absent\":{},\"overtime\":{},\"buffer\":{},\"cents\":{},\"seconds\":{took:.3},\"after\":{:.3},\"bound\":{},\"iterations\":{}}}",
            day.name,
            plan.unassigned.len(),
            plan.overtime_minutes,
            plan.buffer_seconds,
            plan.cost_cents,
            found.after.as_secs_f64(),
            found.bound.map_or("null".to_string(), |bound| bound.to_string()),
            found.iterations
        ))
    })
}

/// The yardstick days whose name holds this text.
fn days(folder: &str, part: &str) -> Result<Vec<Day>, String> {
    let mut names = Vec::new();
    for entry in std::fs::read_dir(format!("{folder}/days")).map_err(|error| format!("{folder}: {error}"))? {
        let name = entry.map_err(|error| error.to_string())?.file_name().to_string_lossy().into_owned();
        names.extend(name.contains(part).then_some(name));
    }
    names.sort();
    if names.is_empty() {
        return Err(format!("no day in {folder} is called {part}"));
    }
    let day =
        |name| Day::from_json(&read(&format!("{folder}/days/{name}"))?).map_err(|error| format!("{name}: {error}"));
    names.into_iter().map(day).collect()
}

/// The day without one of its visits, which is the job to book instead: in windows of this many hours on every full hour.
/// `None` when the rest does not hold without it, as when a lunch was only possible at that customer.
fn to_book(day: &Day, visit: usize, hours: i64, copies: usize) -> Result<Option<Date>, String> {
    let others = |index: &usize| *index != visit;
    let order: Vec<usize> = (0..day.visits.len()).filter(others).chain(std::iter::repeat_n(visit, copies)).collect();
    let places = (0..day.technicians.len()).chain(order.iter().map(|&index| day.technicians.len() + index));
    let mut booked = Day {
        visits: order.iter().map(|&index| day.visits[index].clone()).collect(),
        onward: places.map(|from| order.iter().map(|&to| day.onward[from][to]).collect()).collect(),
        homeward: order.iter().map(|&from| day.homeward[from].clone()).collect(),
        ..day.clone()
    };
    for who in &mut booked.technicians {
        who.max_overtime_minutes = 0;
        who.route =
            who.route.iter().filter(|&index| others(index)).map(|&index| index - usize::from(index > visit)).collect();
    }
    let job = booked.visits.len() - copies;
    let shift = |who: &engine::day::Technician| who.shift.start + (-who.shift.start).rem_euclid(3600)..who.shift.end;
    let able = booked.technicians.iter().filter(|who| who.services.contains(&booked.visits[job].service));
    let hourly = able.flat_map(|who| shift(who).step_by(3600).filter(|start| start + hours * 3600 <= who.shift.end));
    let starts: std::collections::BTreeSet<i64> = hourly.collect();
    for (copy, visit) in booked.visits[job..].iter_mut().enumerate() {
        visit.id = format!("{}-{copy}", visit.id);
        visit.window = Span { start: 0, end: hours * 3600 };
    }
    let problem = Problem::new(&booked).map_err(|error| format!("{} without {visit}: {error}", day.name))?;
    if booked.technicians.iter().enumerate().any(|(who, each)| solve(&problem, who, &each.route).is_none()) {
        return Ok(None);
    }
    let detour = |(who, technician): (usize, &engine::day::Technician)| {
        let places = std::iter::once(who).chain(technician.route.iter().map(|&index| booked.technicians.len() + index));
        let ends = technician.route.iter().copied().map(Some).chain([None]);
        let minutes = |from: usize, to: Option<usize>| {
            let leg = match to {
                Some(visit) => booked.onward[from][visit],
                None => booked.homeward[from.checked_sub(booked.technicians.len())?][who],
            };
            leg.map(|leg| i64::from(leg.minutes))
        };
        let more = |(from, to): (usize, Option<usize>)| {
            let direct = if technician.route.is_empty() { 0 } else { minutes(from, to)? };
            Some((minutes(from, Some(job))? + minutes(booked.technicians.len() + job, to)? - direct) * 60)
        };
        places.zip(ends).filter_map(more).min()
    };
    let detours = booked.technicians.iter().enumerate().map(detour).collect();
    Ok(Some(Date { starts: starts.into_iter().collect(), copies, held: Vec::new(), detours, day: booked }))
}

/// Books the visits of the yardstick days again.
fn book(folder: &str, at_once: &str, changes: &[&str]) -> Result<(), String> {
    let (mut reach, mut only, mut every, mut hours) = (Reach::default(), "", 1, 2);
    for change in changes {
        let (name, value) = change.split_once('=').ok_or_else(|| format!("{change} is not name=value"))?;
        match name {
            "technicians" => reach.technicians = number(name, value)?,
            "moves" => reach.moves = number(name, value)?,
            "kept" => reach.kept = number(name, value)?,
            "arrangements" => reach.arrangements = number(name, value)?,
            "every" => every = number(name, value)?,
            "hours" => hours = number(name, value)?,
            "only" => only = value,
            _ => return Err(format!("there is no {name} to change")),
        }
    }
    let mut jobs = Vec::new();
    for day in days(folder, only)? {
        jobs.extend((0..day.visits.len()).step_by(every).map(|visit| (day.clone(), visit)));
    }
    at_the_same_time(number("at once", at_once)?, &jobs, |(day, visit)| {
        let named = |error: &dyn std::fmt::Display| format!("{} without {visit}: {error}", day.name);
        let Some(date) = to_book(day, *visit, hours, 4)? else {
            return Ok(format!("{{\"day\":\"{}\",\"job\":{visit},\"holds\":false}}", day.name));
        };
        let dates = [date];
        let pass = |reach| {
            let began = Instant::now();
            let found = booking::search(&dates, reach, || false).map_err(|error| named(&error))?;
            Ok::<_, String>((began.elapsed().as_secs_f64() * 1_000.0, found))
        };
        let (first, standing) = pass(reach.standing())?;
        let (both, found) = pass(reach)?;
        let began = Instant::now();
        let offers = booking::offer(&dates, &found, 4).map_err(|error| named(&error))?;
        let choosing = began.elapsed().as_secs_f64() * 1_000.0;
        let best = |found: &[booking::Found]| -> Vec<Option<i64>> {
            found[0].windows.iter().map(|places| places.first().map(|place| place.cents)).collect()
        };
        let (standing, moved) = (best(&standing), best(&found));
        let list = |cents: &[Option<i64>]| serde_json::to_string(cents).map_err(|error| named(&error));
        Ok(format!(
            "{{\"day\":\"{}\",\"job\":{visit},\"standing\":{},\"moved\":{},\"offers\":{:?},\"firstMs\":{first:.3},\"ms\":{both:.3},\"offerMs\":{choosing:.3}}}",
            day.name,
            list(&standing)?,
            list(&moved)?,
            offers.offers.iter().map(|offer| offer.cents).collect::<Vec<_>>()
        ))
    })
}

fn train(folder: &str, part: &str) -> Result<(), String> {
    for day in days(folder, part)? {
        work(&day)?;
        work(&ruled(day)?)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_training_works_through_days_of_every_kind() {
        super::train("../../yardstick", "t3-w").expect("days that can be planned");
        assert!(super::train("../../yardstick", "t4-").is_err(), "there are no such days");
    }

    #[test]
    fn books_a_visit_again_where_it_was() {
        let days = super::days("../../yardstick", "t5-w2h").expect("yardstick days");
        let mut again = 0;
        for (day, visit) in days.iter().flat_map(|day| (0..day.visits.len()).map(move |visit| (day, visit))) {
            let Some(date) = super::to_book(day, visit, 2, 4).expect("a day of its own") else { continue };
            let found = super::booking::search(std::slice::from_ref(&date), super::Reach::default(), || false);
            let found = found.expect("a day that holds").remove(0);
            // It held in its own window before, so it can be booked there when that window is on the hour.
            let window = date.starts.iter().position(|&start| start == day.visits[visit].window.start);
            again += usize::from(window.is_some_and(|window| !found.windows[window].is_empty()));
            assert!(window.is_none_or(|window| !found.windows[window].is_empty()), "{} without {visit}", day.name);
        }
        assert!(again > 50, "only {again} visits were booked again");
        super::book("../../yardstick", "2", &["only=tiny-t2-v6", "every=3"]).expect("days to book");
        assert!(super::book("../../yardstick", "1", &["speed=3"]).is_err(), "there is no such change");
    }
}
