//! Every made-up route in `fixtures/route-timings.jsonl` is timed as the Java scheduler times it, and the checker accepts
//! the result. A route that has no timing breaks the same rules by as much. Java's `EngineFixtureTest` keeps the file
//! equal to what Java says.

use engine::checker::{Plan, PlannedRoute, check};
use engine::cost::cents;
use engine::day::Day;
use engine::diagnosis::{Broken, diagnose};
use engine::problem::Problem;
use engine::timing::{arrivals, solve};
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    day: Day,
    expected: Option<Expected>,
    /// What a route without a timing breaks.
    broken: Option<Reading>,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reading {
    unqualified: usize,
    roads: usize,
    late: i64,
    outside: i64,
    over: i64,
    lunch: i64,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Expected {
    cost_cents: i64,
    paid_minutes: i64,
    overtime_minutes: i64,
    drive_minutes: i64,
    waiting_minutes: i64,
    meters: i64,
    buffer_seconds: i64,
    lunch: Option<i64>,
    arrivals: Vec<i64>,
    trips: Vec<(i64, i64, usize)>,
}

#[test]
fn times_every_route_as_java_does() {
    // Another file, such as a larger set written for one run, can be named in the environment.
    let committed = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/route-timings.jsonl");
    let file = std::env::var("ENGINE_FIXTURES").unwrap_or_else(|_| committed.into());
    let text = std::fs::read_to_string(&file).expect("the fixture file");
    let (mut timed, mut refused, mut wrong) = (0, 0, Vec::new());
    for line in text.lines() {
        let Case { day, expected, broken } = serde_json::from_str(line).expect("a fixture");
        let problem = Problem::new(&day).expect("a valid day");
        let route = &day.technicians[0].route;
        let timing = solve(&problem, 0, route);
        let found = timing.as_ref().map(|timing| Expected {
            cost_cents: cents(timing.cost),
            paid_minutes: timing.paid,
            overtime_minutes: timing.overtime,
            drive_minutes: timing.drive,
            waiting_minutes: timing.waiting,
            meters: timing.meters,
            buffer_seconds: timing.buffer,
            lunch: timing.lunch,
            arrivals: arrivals(&problem, 0, route, timing),
            trips: timing.trips.iter().map(|trip| (trip.departure, trip.returned, trip.end - trip.first)).collect(),
        });
        if found != expected {
            wrong.push(format!("{}\n  Java {expected:?}\n  Rust {found:?}", day.name));
        }
        let Broken { unqualified, roads, late, outside, over, lunch } = diagnose(&day, &problem, 0);
        let reading = Reading { unqualified, roads, late, outside, over, lunch };
        let holds = Reading { unqualified: 0, roads: 0, late: 0, outside: 0, over: 0, lunch: 0 };
        assert_eq!(reading, broken.unwrap_or(holds), "{}: what is broken", day.name);
        let Some(timing) = timing else {
            refused += 1;
            continue;
        };
        timed += 1;
        let plan = Plan {
            routes: vec![PlannedRoute::new(&problem, 0, route, &timing)],
            unassigned: Vec::new(),
            cost_cents: cents(timing.cost),
            overtime_minutes: timing.overtime,
            buffer_seconds: timing.buffer,
        };
        assert_eq!(check(&day, &plan), Ok(()), "{} fails the checker", day.name);
    }
    println!("{timed} routes timed, {refused} refused, {} different", wrong.len());
    assert!(wrong.is_empty(), "{} routes differ, first:\n{}", wrong.len(), wrong[..wrong.len().min(3)].join("\n"));
    assert!(timed > 100 && refused > 20, "the fixtures should hold both kinds of route");
}
