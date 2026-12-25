//! The yardstick days: the best known plans, which other code found and priced, cost here what that code says, and both
//! they and the booked plans keep every rule.

use engine::checker::{Plan, PlannedRoute, check};
use engine::cost::cents;
use engine::day::Day;
use engine::problem::Problem;
use engine::timing::solve;
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Best {
    best_cents: i64,
    bound_cents: i64,
    proven: bool,
    routes: Vec<Vec<usize>>,
}

/// Times and checks a whole plan and returns its cents and buffer seconds.
fn price(day: &Day, problem: &Problem, routes: &[Vec<usize>]) -> (i64, i64) {
    let mut plan =
        Plan { routes: Vec::new(), unassigned: Vec::new(), cost_cents: 0, overtime_minutes: 0, buffer_seconds: 0 };
    let mut cost = 0;
    for (technician, route) in routes.iter().enumerate() {
        let timing = solve(problem, technician, route)
            .unwrap_or_else(|| panic!("{}: technician {technician}'s route has no timing", day.name));
        cost += timing.cost;
        plan.buffer_seconds += timing.buffer;
        plan.overtime_minutes += timing.overtime;
        plan.routes.push(PlannedRoute::new(problem, technician, route, &timing));
    }
    plan.cost_cents = cents(cost);
    assert_eq!(check(day, &plan), Ok(()), "the checker on {}", day.name);
    (plan.cost_cents, plan.buffer_seconds)
}

#[test]
fn the_best_known_plans_cost_what_they_should() {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../yardstick");
    let read = |file: &str| std::fs::read_to_string(format!("{folder}/{file}")).expect("a yardstick file");
    let known: BTreeMap<String, Best> = serde_json::from_str(&read("best.json")).expect("the best known plans");
    for (name, best) in &known {
        let day = Day::from_json(&read(&format!("days/{name}.json"))).expect("a valid day");
        let problem = Problem::new(&day).expect("a valid day");
        assert_eq!(price(&day, &problem, &best.routes), (best.best_cents, 0), "the best known plan of {name}");
        let booked: Vec<Vec<usize>> = day.technicians.iter().map(|technician| technician.route.clone()).collect();
        let (cost, buffer) = price(&day, &problem, &booked);
        assert!(cost >= best.bound_cents && buffer == 0, "the booked plan of {name}");
        assert!(best.bound_cents <= best.best_cents, "the bound of {name}");
        // A proven plan's bound is its own cost before rounding.
        assert!(!best.proven || best.best_cents - best.bound_cents <= 1, "the proof of {name}");
    }
    assert!(known.len() > 40);
}
