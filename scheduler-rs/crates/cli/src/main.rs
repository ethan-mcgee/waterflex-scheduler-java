//! Runs the engine on day files.
//!
//! `scheduler-cli speed <seconds> <day.json> <routes.json>` times every route of the routes file over and over: a list of
//! `[technician, [visit, ...]]`. It prints exact timings per second, the same with the constant-time bound in front, and
//! a sum of the costs that another engine can be compared on.

use engine::day::Day;
use engine::problem::Problem;
use engine::segment::{Bound, bound_route};
use engine::timing::solve;
use std::hint::black_box;
use std::process::ExitCode;
use std::time::{Duration, Instant};

type Route = (usize, Vec<usize>);

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let result = match arguments.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["speed", seconds, day, routes] => speed(seconds, day, routes),
        _ => Err("usage: scheduler-cli speed <seconds> <day.json> <routes.json>".into()),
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
