//! Runs the engine on day files.
//!
//! `scheduler-cli speed <seconds> <day.json> <routes.json>` times every route of the routes file over and over: a list of
//! `[technician, [visit, ...]]`. It prints exact timings per second, the same with the constant-time bound in front, and
//! a sum of the costs that another engine can be compared on.
//!
//! `scheduler-cli yardstick <folder> <seconds> <threads> <seeds> <at once> [name=value ...]` searches every yardstick day
//! from its booked plan and prints how far each plan is above the best known one. `name=value` changes the search's
//! tuning: `removed`, `longest`, `hot`, `cold`, `blink`, `round`, `proof` or `only` for days whose name holds a text.

use engine::checker::check;
use engine::day::Day;
use engine::problem::Problem;
use engine::search::{Limits, Tuning, search};
use engine::segment::{Bound, bound_route};
use engine::timing::solve;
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
        _ => Err("usage: scheduler-cli speed <seconds> <day.json> <routes.json>\n       scheduler-cli yardstick <folder> <seconds> <threads> <seeds> <at once> [name=value ...]".into()),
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
    let time = Some(Duration::from_secs_f64(number("seconds", seconds)?));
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
        let cents = |field: &str| best[field].as_i64().ok_or_else(|| format!("{name} has no {field}"));
        let known = (cents("bestCents")?, cents("boundCents")?);
        jobs.extend((0..seeds).map(|seed| (day.clone(), known, seed)));
    }
    let next = AtomicUsize::new(0);
    let failed = AtomicBool::new(false);
    std::thread::scope(|scope| {
        for _ in 0..at_once {
            scope.spawn(|| {
                while let Some((day, known, seed)) = jobs.get(next.fetch_add(1, Ordering::Relaxed)) {
                    match measure(day, *known, Limits { time, iterations: None, threads, seed: *seed }, tuning) {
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
