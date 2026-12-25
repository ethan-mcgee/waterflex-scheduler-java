//! Every made-up route in `fixtures/route-timings.jsonl` is timed as the Java scheduler times it, at its best times and
//! at the starts it already has. A route that has no timing breaks the same rules by as much. Java's `EngineFixtureTest`
//! keeps the file equal to what Java says.

use engine::checker::Used;
use engine::cost::cents;
use engine::day::Day;
use engine::diagnosis::{Broken, diagnose, uses};
use engine::evaluate::{Timed, Unheld, kept, timed};
use engine::problem::Problem;
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct Case {
    day: Day,
    expected: Option<Expected>,
    /// What a route without a timing breaks.
    broken: Option<Reading>,
    /// When each visit is planned to start.
    starts: Vec<i64>,
    kept: Option<Expected>,
    /// Why the route does not hold at those starts.
    unheld: Option<String>,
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

impl From<&Timed> for Expected {
    fn from(Timed { timing, route }: &Timed) -> Self {
        Self {
            cost_cents: cents(timing.cost),
            paid_minutes: timing.paid,
            overtime_minutes: timing.overtime,
            drive_minutes: timing.drive,
            waiting_minutes: timing.waiting,
            meters: timing.meters,
            buffer_seconds: timing.buffer,
            lunch: route.lunch,
            arrivals: route.trips.iter().flat_map(|trip| trip.arrivals.iter().copied()).collect(),
            trips: route.trips.iter().map(|trip| (trip.departure, trip.returned, trip.visits.len())).collect(),
        }
    }
}

/// The contract's name for why a route does not hold.
fn named(why: Unheld) -> &'static str {
    match why {
        Unheld::NoRoomForLunch => "NO_ROOM_FOR_LUNCH",
        Unheld::StartsNotKept => "PLANNED_STARTS_NOT_KEPT",
        Unheld::NotQualified => "NOT_QUALIFIED",
    }
}

#[test]
fn times_every_route_as_java_does() {
    // Another file, such as a larger set written for one run, can be named in the environment.
    let committed = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/route-timings.jsonl");
    let file = std::env::var("ENGINE_FIXTURES").unwrap_or_else(|_| committed.into());
    let text = std::fs::read_to_string(&file).expect("the fixture file");
    let (mut holding, mut refused, mut wrong) = (0, 0, Vec::new());
    let mut at_starts: BTreeMap<Option<String>, usize> = BTreeMap::new();
    for line in text.lines() {
        let case: Case = serde_json::from_str(line).expect("a fixture");
        let Case { day, expected, broken, starts, kept: expected_at_starts, unheld } = case;
        let problem = Problem::new(&day).expect("a valid day");
        let route = &day.technicians[0].route;
        let best = timed(&day, &problem, 0, route).expect("times that keep the rules");
        let found = best.as_ref().map(Expected::from);
        if found != expected {
            wrong.push(format!("{}\n  Java {expected:?}\n  Rust {found:?}", day.name));
        }
        let (found, why) = match kept(&day, &problem, 0, route, &starts).expect("times that keep the rules") {
            Ok(kept) => (Some(Expected::from(&kept)), None),
            Err(why) => (None, Some(named(why).to_owned())),
        };
        if (&found, &why) != (&expected_at_starts, &unheld) {
            let java = format!("{expected_at_starts:?} {unheld:?}");
            wrong.push(format!("{} at {starts:?}\n  Java {java}\n  Rust {found:?} {why:?}", day.name));
        }
        *at_starts.entry(why).or_default() += 1;
        let Broken { unqualified, roads, late, outside, over, lunch } = diagnose(&day, &problem, 0);
        let reading = Reading { unqualified, roads, late, outside, over, lunch };
        let holds = Reading { unqualified: 0, roads: 0, late: 0, outside: 0, over: 0, lunch: 0 };
        assert_eq!(reading, broken.unwrap_or(holds), "{}: what is broken", day.name);
        match best {
            Some(best) => {
                assert_eq!(uses(&day, &problem, 0), Some(Used::from(&best.timing)), "{}: what it uses", day.name);
                holding += 1;
            }
            None => {
                assert_eq!(uses(&day, &problem, 0).is_none(), reading.roads > 0, "{}: what it uses", day.name);
                refused += 1;
            }
        }
    }
    println!("{holding} routes timed, {refused} refused, {at_starts:?} at their starts, {} different", wrong.len());
    assert!(wrong.is_empty(), "{} routes differ, first:\n{}", wrong.len(), wrong[..wrong.len().min(3)].join("\n"));
    assert!(holding > 100 && refused > 20, "the fixtures should hold both kinds of route");
    assert!(at_starts.len() == 3 && at_starts.values().all(|&count| count >= 20), "{at_starts:?}");
}
