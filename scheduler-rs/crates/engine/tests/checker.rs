//! The checker refuses a plan as soon as one thing about it is wrong. Each case starts from a plan it accepts.

use engine::checker::{Plan, PlannedRoute, check};
use engine::cost::cents;
use engine::day::{Day, Span};
use engine::problem::Problem;
use engine::timing::solve;

/// Every fixture route with visits that has a timing.
fn plans() -> Vec<(Day, Plan)> {
    let text = include_str!("../../../fixtures/route-timings.jsonl");
    let mut plans = Vec::new();
    for line in text.lines() {
        let line: serde_json::Value = serde_json::from_str(line).expect("a fixture");
        let day = Day::from_json(&line["day"].to_string()).expect("a valid day");
        let problem = Problem::new(&day).expect("a valid day");
        let route = &day.technicians[0].route;
        let Some(timing) = solve(&problem, 0, route).filter(|_| !route.is_empty()) else { continue };
        let plan = Plan {
            routes: vec![PlannedRoute::new(&problem, 0, route, &timing)],
            unassigned: Vec::new(),
            cost_cents: cents(timing.cost),
            overtime_minutes: timing.overtime,
            buffer_seconds: timing.buffer,
        };
        assert_eq!(check(&day, &plan), Ok(()));
        plans.push((day, plan));
    }
    assert!(plans.len() > 100);
    plans
}

fn refuses(what: &str, spoil: impl Fn(&mut Day, &mut Plan) -> bool) {
    let mut spoiled = 0;
    for (mut day, mut plan) in plans() {
        if spoil(&mut day, &mut plan) {
            assert!(check(&day, &plan).is_err(), "{}: the checker accepts {what}", day.name);
            spoiled += 1;
        }
    }
    assert!(spoiled > 5, "only {spoiled} plans show {what}");
}

#[test]
fn refuses_wrong_totals() {
    refuses("a wrong cost", |_, plan| {
        plan.cost_cents += 1;
        true
    });
    refuses("hidden buffer use", |_, plan| {
        let used = plan.buffer_seconds > 0;
        plan.buffer_seconds = 0;
        used
    });
    refuses("wrong overtime", |_, plan| {
        plan.overtime_minutes += 1;
        true
    });
}

#[test]
fn refuses_wrong_times() {
    refuses("a return before the drive allows", |_, plan| {
        plan.routes[0].trips[0].returned -= 1;
        true
    });
    refuses("an arrival as the window closes", |day, plan| {
        let trip = &mut plan.routes[0].trips[0];
        trip.arrivals[0] = day.visits[trip.visits[0]].window.end;
        true
    });
    refuses("an arrival before the window opens", |day, plan| {
        let trip = &mut plan.routes[0].trips[0];
        trip.arrivals[0] = day.visits[trip.visits[0]].window.start - 1;
        true
    });
    refuses("a lunch past its window", |day, plan| {
        let Some(rule) = day.technicians[0].lunch else { return false };
        plan.routes[0].lunch = Some(rule.window.end - rule.minutes * 60 + 1);
        true
    });
    refuses("a lunch left out", |_, plan| plan.routes[0].lunch.take().is_some());
    refuses("a lunch during a job", |day, plan| {
        let Some(rule) = day.technicians[0].lunch else { return false };
        // A minute into a job, in the first job whose second minute the lunch window allows.
        let arrivals = plan.routes[0].trips.iter().flat_map(|trip| &trip.arrivals);
        let during = arrivals
            .map(|arrival| arrival + 60)
            .find(|start| rule.window.start <= *start && start + rule.minutes * 60 <= rule.window.end);
        plan.routes[0].lunch = during;
        during.is_some()
    });
}

#[test]
fn refuses_broken_limits() {
    refuses("more paid minutes than allowed", |day, plan| {
        let trips = &plan.routes[0].trips;
        // Less than the work alone, whatever the lunch takes away.
        let work: i64 = trips.iter().flat_map(|trip| &trip.visits).map(|&visit| day.visits[visit].minutes).sum();
        day.technicians[0].max_paid_minutes = work - 1;
        true
    });
    refuses("work during time off", |day, plan| {
        let trip = &plan.routes[0].trips[0];
        day.technicians[0].absences.push(Span { start: trip.returned - 1, end: trip.returned + 60 });
        true
    });
    refuses("a departure before the shift", |day, plan| {
        day.technicians[0].shift.start = plan.routes[0].trips[0].departure + 1;
        true
    });
    refuses("a service the technician may not do", |day, _| {
        day.technicians[0].services.clear();
        true
    });
    refuses("a road that does not exist", |day, plan| {
        day.onward[0][plan.routes[0].trips[0].visits[0]] = None;
        true
    });
}

#[test]
fn refuses_wrong_visits() {
    refuses("a visit left out in silence", |_, plan| {
        let trip = &mut plan.routes[0].trips[0];
        trip.visits.pop();
        trip.arrivals.pop();
        true
    });
    refuses("a visit both planned and left out", |_, plan| {
        plan.unassigned.push(plan.routes[0].trips[0].visits[0]);
        true
    });
    refuses("a locked visit that is not where it was", |day, _| {
        let who = &mut day.technicians[0];
        let several = who.route.len() > 1;
        if several {
            who.route.swap(0, 1);
            who.locked = 1;
        }
        several
    });
    refuses("a visit the day does not have", |day, plan| {
        plan.unassigned.push(day.visits.len());
        true
    });
}
