//! Repairs and days in progress. Whatever the changed day allows must be possible on the day as it was, with the same
//! past, and going on as planned must still be allowed.

mod common;

use common::brute::orders;
use common::{RATES, Random, searched, small_day, technician, town_day, visit};
use engine::checker::{Plan, PlannedRoute, check, check_route};
use engine::cost::{cents, numerator};
use engine::day::{Day, Leg, Lunch, LunchOrder, Span, Technician, VERSION};
use engine::problem::Problem;
use engine::replan::{in_progress, with_absence};
use engine::timing::solve;
use std::collections::{HashMap, HashSet};

/// Some moments of a small day, one before it and one after it.
fn moments(seed: u64) -> [i64; 6] {
    let random = &mut Random::new(seed);
    let mut during = || (470 + random.below(500)) * 60;
    [during(), during(), during(), during(), 0, 1_500 * 60]
}

/// Half of the plans are poor ones, which do things that a good plan avoids.
fn iterations(seed: u64) -> u64 {
    if seed.is_multiple_of(2) { 200 } else { 1 }
}

/// A drive to a visit, or home.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Drive {
    to: Option<usize>,
    /// The start of the job there, or the return.
    there: i64,
    /// The first moment the technician could have left, and the last one that still gets there in time.
    first: i64,
    last: i64,
    road: i64,
}

/// Every drive of a route, by the day's own words.
fn drives(day: &Day, index: usize, route: &PlannedRoute) -> Vec<Drive> {
    let who = &day.technicians[index];
    let minutes = |leg: Option<Leg>| i64::from(leg.expect("a road").minutes) * 60;
    let lunch = who.lunch.zip(route.lunch).map(|(rule, start)| (rule.order, start, start + rule.minutes * 60));
    let mut all = Vec::new();
    for trip in &route.trips {
        let (mut row, mut first, mut free) = (index, trip.departure, trip.departure);
        for (&visit, &arrival) in trip.visits.iter().zip(&trip.arrivals) {
            // A lunch on arrival comes after the drive, and one before the drive holds it up.
            let eaten = lunch.filter(|&(_, start, _)| (free..arrival).contains(&start) && start >= trip.departure);
            let there = match eaten {
                Some((LunchOrder::DriveThenLunch, start, _)) => start,
                _ => arrival,
            };
            if let Some((LunchOrder::LunchThenDrive, _, end)) = eaten {
                first = end;
            }
            let road = minutes(day.onward[row][visit]);
            all.push(Drive { to: Some(visit), there: arrival, first, last: there - road, road });
            row = day.technicians.len() + visit;
            free = arrival + day.visits[visit].minutes * 60;
            first = free;
        }
        if let Some((LunchOrder::LunchThenDrive, start, end)) = lunch
            && (free..trip.returned).contains(&start)
        {
            first = end;
        }
        let road = minutes(day.homeward[row - day.technicians.len()][index]);
        all.push(Drive { to: None, there: trip.returned, first, last: trip.returned - road, road });
    }
    all
}

/// Requires that this route, planned on the day as it stands at `now`, is possible on the day as it was after what the
/// technician had done by then.
fn holds(day: &Day, index: usize, before: &PlannedRoute, after: &PlannedRoute, now: i64) {
    let name = format!("{} at {now}, technician {index}: {before:?} became {after:?}", day.name);
    let mut after = after.clone();
    let eaten = before.lunch.filter(|&start| start < now);
    if eaten.is_some() {
        // A lunch eaten off the clock is over and no longer in the day.
        assert!(after.lunch.is_none() || after.lunch == eaten, "another lunch before now: {name}");
        after.lunch = eaten;
    } else if after.lunch.is_none() {
        after.lunch = before.lunch;
    }
    let mut broken = Vec::new();
    check_route(day, index, &after, &mut broken);
    assert!(broken.is_empty(), "{broken:?}: {name}");
    assert!(eaten.is_some() || after.lunch.is_none_or(|start| start >= now), "a lunch in the past: {name}");
    let (old, new) = (drives(day, index, before), drives(day, index, &after));
    let begun = old.iter().take_while(|drive| drive.first < now).count();
    assert!(new.len() >= begun, "a drive that has begun is gone: {name}");
    for (old, new) in old[..begun].iter().zip(&new) {
        assert_eq!((old.to, old.there), (new.to, new.there), "what has happened has changed: {name}");
    }
    assert!(new[begun..].iter().all(|drive| drive.last >= now), "sent off before now: {name}");
    let departures = |route: &PlannedRoute| -> Vec<i64> {
        route.trips.iter().map(|trip| trip.departure).filter(|departure| *departure < now).collect()
    };
    assert_eq!(departures(before), departures(&after), "{name}");
}

#[test]
fn what_has_happened_stays_and_the_rest_is_possible() {
    let (mut routes, mut changed) = (0, 0);
    for seed in 0..1_000 {
        let day = small_day(seed, 2);
        let problem = Problem::new(&day).expect("a valid day");
        let Some((found, plan)) = searched(&day, iterations(seed)) else { continue };
        for now in moments(seed) {
            let later = in_progress(&day, &plan, now).expect("a day in progress");
            let after = Problem::new(&later).expect("a valid day");
            for (index, before) in plan.routes.iter().enumerate() {
                // Going on as planned costs the same and has the same times.
                let route = &found.routes[index];
                let (own, same) = (solve(&problem, index, route), solve(&after, index, route));
                let (own, same) = (own.expect("a timing"), same.expect("a timing of the route as planned"));
                assert_eq!((own.cost, own.overtime), (same.cost, same.overtime), "{} at {now}", day.name);
                let going_on = PlannedRoute::new(&after, index, route, &same);
                assert_eq!(before.trips, going_on.trips, "{} at {now}", day.name);
                orders(&later, &after, index, |order, timing| {
                    holds(&day, index, before, &PlannedRoute::new(&after, index, order, &timing), now);
                    routes += 1;
                    changed += usize::from(order != route.as_slice());
                });
                assert_eq!(after.technicians[index].capacity, problem.technicians[index].capacity);
            }
        }
    }
    eprintln!("{routes} routes, {changed} changed");
    assert!(changed > 10_000, "{changed}");
}

/// Where a technician is and from when they can go on.
#[derive(Debug, Clone, Copy)]
struct State {
    /// The customer they are at; `None` at the start point.
    at: Option<usize>,
    free: i64,
    /// The working interval they are out in, or the first one they could leave in.
    interval: usize,
    hungry: bool,
}

/// Every way a technician can go on, walked by hand. Only the paid limit is left out.
struct Simulation<'a> {
    day: &'a Day,
    index: usize,
    /// The shift up to the overtime limit, without the time off.
    intervals: Vec<Span>,
    /// The visits that others have to do.
    others: Vec<usize>,
    possible: HashSet<Vec<usize>>,
}

impl<'a> Simulation<'a> {
    fn new(day: &'a Day, index: usize, others: Vec<usize>) -> Self {
        let who = &day.technicians[index];
        let end = who.shift.end + who.max_overtime_minutes * 60;
        let mut intervals = vec![Span { start: who.shift.start, end }];
        for off in &who.absences {
            let last = intervals.pop().expect("an interval");
            intervals.extend([Span { end: off.start, ..last }, Span { start: off.end, ..last }]);
        }
        Self { day, index, intervals, others, possible: HashSet::new() }
    }

    /// The end of a lunch that starts as soon as it can from this moment on.
    fn eat(&self, from: i64) -> Option<i64> {
        let rule = self.day.technicians[self.index].lunch?;
        let end = from.max(rule.window.start) + rule.minutes * 60;
        (end <= rule.window.end).then_some(end)
    }

    fn go_on(&mut self, order: &mut Vec<usize>, state: State) {
        let (day, who) = (self.day, &self.day.technicians[self.index]);
        let first = who.lunch.map(|rule| rule.order);
        // Lunch is eaten at the start point, or at a customer after the job when it comes before the drive.
        if state.hungry
            && (state.at.is_none() || first == Some(LunchOrder::LunchThenDrive))
            && let Some(end) = self.eat(state.free)
        {
            self.go_on(order, State { free: end, hungry: false, ..state });
        }
        let Some(&interval) = self.intervals.get(state.interval) else {
            if !state.hungry && order.len() >= who.locked {
                self.possible.insert(order.clone());
            }
            return;
        };
        let (row, leave) = match state.at {
            None => {
                self.go_on(order, State { interval: state.interval + 1, ..state });
                (self.index, state.free.max(interval.start))
            }
            Some(visit) => {
                let home = day.homeward[visit][self.index].map(|leg| state.free + i64::from(leg.minutes) * 60);
                if let Some(home) = home.filter(|home| *home <= interval.end) {
                    self.go_on(order, State { at: None, free: home, interval: state.interval + 1, ..state });
                }
                (day.technicians.len() + visit, state.free)
            }
        };
        if leave >= interval.end {
            return;
        }
        for (number, visit) in day.visits.iter().enumerate() {
            let fixed = who.route[..who.locked].get(order.len()).is_some_and(|locked| *locked != number);
            let Some(leg) = day.onward[row][number] else { continue };
            if fixed || order.contains(&number) || self.others.contains(&number) {
                continue;
            }
            let there = leave + i64::from(leg.minutes) * 60;
            let fed = self.eat(there).filter(|_| state.hungry && first == Some(LunchOrder::DriveThenLunch));
            for (ready, hungry) in [(Some(there), state.hungry), (fed, false)] {
                let arrival = ready.map(|ready| ready.max(visit.window.start));
                if let Some(arrival) = arrival.filter(|arrival| *arrival < visit.window.end) {
                    order.push(number);
                    let free = arrival + visit.minutes * 60;
                    self.go_on(order, State { at: Some(number), free, hungry, ..state });
                    order.pop();
                }
            }
        }
    }

    /// Where the technician is at `now` when they went by this route, after these drives.
    fn state(&self, route: &PlannedRoute, begun: &[Drive], now: i64) -> State {
        let who = &self.day.technicians[self.index];
        let mut state = State { at: None, free: now.max(who.shift.start), interval: 0, hungry: false };
        // Whoever is still on the way to a customer may eat there before the job.
        let mut meal = None;
        match begun.last() {
            None => {}
            Some(Drive { to: None, there, .. }) => state.free = now.max(there + 60),
            Some(Drive { to: Some(visit), there, first, road, .. }) => {
                if who.lunch.is_some_and(|rule| rule.order == LunchOrder::DriveThenLunch) {
                    meal = self.eat(now.max(first + road)).filter(|end| end <= there);
                }
                state.at = Some(*visit);
                state.free = now.max(there + self.day.visits[*visit].minutes * 60);
                let out = self.intervals.iter().position(|each| (each.start..each.end).contains(there));
                state.interval = out.expect("work in an interval");
            }
        }
        if let Some((rule, start)) = who.lunch.zip(route.lunch) {
            // A lunch planned for the return may no longer fit a minute after it, and is then eaten as planned.
            state.hungry = start >= now && meal.is_none() && (state.at.is_some() || self.eat(state.free).is_some());
            if !state.hungry && meal.is_none() {
                state.free = state.free.max(start + rule.minutes * 60);
            }
        }
        state
    }
}

/// What the changed day allows is what the technicians can still do from where they are.
#[test]
fn what_is_still_possible_is_allowed() {
    let mut compared = 0;
    for seed in 0..1_000 {
        let mut day = small_day(seed, 2);
        for who in &mut day.technicians {
            who.max_paid_minutes = 1_440;
        }
        let Some((_, plan)) = searched(&day, iterations(seed)) else { continue };
        for now in moments(seed) {
            let later = in_progress(&day, &plan, now).expect("a day in progress");
            let problem = Problem::new(&later).expect("a valid day");
            let begun = |(index, route): (usize, &PlannedRoute)| -> Vec<Drive> {
                drives(&day, index, route).into_iter().filter(|drive| drive.first < now).collect()
            };
            let begun: Vec<Vec<Drive>> = plan.routes.iter().enumerate().map(begun).collect();
            for index in 0..2 {
                let other = &day.technicians[1 - index];
                let mut others: Vec<usize> = begun[1 - index].iter().filter_map(|drive| drive.to).collect();
                others.extend(&other.route[..other.locked]);
                let mut simulation = Simulation::new(&day, index, others);
                let state = simulation.state(&plan.routes[index], &begun[index], now);
                simulation.go_on(&mut begun[index].iter().filter_map(|drive| drive.to).collect(), state);
                let mut allowed = HashSet::new();
                orders(&later, &problem, index, |order, _| {
                    allowed.insert(order.to_vec());
                });
                let (extra, missing): (Vec<_>, Vec<_>) = (
                    allowed.difference(&simulation.possible).collect(),
                    simulation.possible.difference(&allowed).collect(),
                );
                assert!(
                    extra.is_empty() && missing.is_empty(),
                    "{} at {now}, technician {index} in {state:?}: allows {extra:?} and not {missing:?}: {plan:?}",
                    day.name
                );
                compared += allowed.len();
            }
        }
    }
    eprintln!("{compared} orders");
    assert!(compared > 50_000, "{compared}");
}

#[test]
fn changing_a_day_twice_is_the_same_as_changing_it_once() {
    let mut compared = 0;
    for seed in 0..1_000 {
        let day = small_day(seed, 2);
        let Some((found, plan)) = searched(&day, iterations(seed)) else { continue };
        let random = &mut Random::new(seed);
        let first = (470 + random.below(400)) * 60;
        let second = first + random.below(200) * 60;
        let once = in_progress(&day, &plan, second).expect("a day in progress");
        let between = in_progress(&day, &plan, first).expect("a day in progress");
        let same = found.plan(&Problem::new(&between).expect("a valid day")).expect("a timing for every route");
        let twice = in_progress(&between, &same, second).expect("a day in progress");
        for index in 0..2 {
            let possible = |day: &Day| {
                let problem = Problem::new(day).expect("a valid day");
                let mut all = HashMap::new();
                orders(day, &problem, index, |order, timing| {
                    let route = PlannedRoute::new(&problem, index, order, &timing);
                    all.insert(order.to_vec(), (timing.cost, timing.buffer, route));
                });
                (problem.technicians[index].capacity, all)
            };
            let (one, two) = (possible(&once), possible(&twice));
            assert_eq!(one, two, "{} at {first} and {second}, technician {index}", day.name);
            compared += one.1.len();
        }
    }
    assert!(compared > 5_000, "{compared}");
}

#[test]
fn a_later_search_keeps_the_past_and_is_no_worse() {
    let mut better = 0;
    for seed in 0..40 {
        let day = town_day(seed);
        // A short search leaves something to find later in the day.
        let (first, plan) = searched(&day, 100).expect("a plan");
        for now in [420 * 60, 690 * 60, 900 * 60] {
            let later = in_progress(&day, &plan, now).expect("a day in progress");
            let problem = Problem::new(&later).expect("a valid day");
            let (found, after) = searched(&later, 2_000).expect("a plan");
            for (index, (old, new)) in plan.routes.iter().zip(&after.routes).enumerate() {
                holds(&day, index, old, new, now);
            }
            let timed = |(index, route): (usize, &Vec<usize>)| solve(&problem, index, route).expect("a timing").value;
            let going_on = first.routes.iter().enumerate().map(timed).sum::<i128>()
                + problem.weights.unassigned * first.unassigned.len() as i128;
            assert!(found.value <= going_on, "{} at {now}", day.name);
            better += usize::from(found.value < going_on);
        }
    }
    assert!(better > 50, "{better}");
}

/// The plan when this technician does not begin another job after `now` and goes home.
fn gone_home(day: &Day, plan: &Plan, index: usize, now: i64) -> Option<Plan> {
    let mut plan = plan.clone();
    let trip = plan.routes[index].trips.last_mut()?;
    let kept = trip.arrivals.iter().take_while(|arrival| **arrival < now).count();
    let last = *trip.visits.get(kept.checked_sub(1)?)?;
    plan.unassigned.extend(trip.visits.drain(kept..));
    trip.arrivals.truncate(kept);
    let home = i64::from(day.homeward[last][index]?.minutes);
    trip.returned = trip.arrivals[kept - 1] + (day.visits[last].minutes + home) * 60;
    claim(day, &mut plan);
    Some(plan)
}

/// Has a changed plan claim what it uses.
fn claim(day: &Day, plan: &mut Plan) {
    let mut cost = 0;
    (plan.overtime_minutes, plan.buffer_seconds) = (0, 0);
    for (index, route) in plan.routes.iter().enumerate() {
        let used = check_route(day, index, route, &mut Vec::new());
        cost += numerator(&day.rates, used.paid, used.overtime, used.meters);
        plan.overtime_minutes += used.overtime;
        plan.buffer_seconds += used.buffer;
    }
    plan.cost_cents = cents(cost);
}

#[test]
fn others_take_over_from_a_technician_who_goes_home() {
    let (now, mut taken_over) = (690 * 60, 0);
    for seed in 0..40 {
        let day = town_day(seed);
        let (found, plan) = searched(&day, 1_000).expect("a plan");
        // Somebody who works through the day without a lunch, so that going home is easy to write down.
        let simple = |index: &usize| day.technicians[*index].lunch.is_none() && plan.routes[*index].trips.len() == 1;
        let Some(sick) = (0..6).find(simple) else { continue };
        let Some(shorter) = gone_home(&day, &plan, sick, now) else { continue };
        let left = shorter.unassigned.len();
        let home = shorter.routes[sick].trips[0].returned;
        let later = in_progress(&day, &shorter, now).expect("a day in progress");
        // They do not come back for overtime either.
        let end = day.technicians[sick].shift.end + day.technicians[sick].max_overtime_minutes * 60;
        let off = Span { start: home.max(now), end };
        let later = if off.start < off.end { with_absence(&later, sick, off).expect("a valid day") } else { later };
        let (after, timed) = searched(&later, 2_000).expect("a plan");
        for (index, (old, new)) in shorter.routes.iter().zip(&timed.routes).enumerate() {
            holds(&day, index, old, new, now);
        }
        assert!(found.routes[sick].starts_with(&after.routes[sick]), "{}: more work for the one who left", day.name);
        assert!(after.unassigned.len() <= left, "{}", day.name);
        taken_over += left - after.unassigned.len();
    }
    assert!(taken_over > 20, "{taken_over}");
}

#[test]
fn time_off_takes_away_the_time_and_a_lunch_it_overlaps() {
    let hours = |start: i64, end: i64| Span { start: start * 3_600, end: end * 3_600 };
    let mut day = town_day(0);
    let lunch = Lunch { window: hours(11, 13), minutes: 30, order: LunchOrder::LunchThenDrive };
    for who in &mut day.technicians {
        (who.shift, who.absences, who.lunch) = (hours(8, 17), Vec::new(), Some(lunch));
        (who.max_paid_minutes, who.max_overtime_minutes) = (1_440, 0);
    }
    let capacity = |day: &Day| Problem::new(day).expect("a valid day").technicians[1].capacity;
    assert_eq!(capacity(&day), 510);
    // Time off that only touches the lunch window leaves the lunch alone.
    for (off, keeps, minutes) in [(hours(13, 17), true, 270), (hours(9, 11), true, 390), (hours(12, 17), false, 240)] {
        let changed = with_absence(&day, 1, off).expect("a valid day");
        assert_eq!((changed.technicians[1].lunch.is_some(), capacity(&changed)), (keeps, minutes), "{off:?}");
        // The same is lost when the regular minutes are given, as on a day in progress, and before the paid limit.
        let mut given = day.clone();
        given.technicians[1].regular_minutes = Some(500);
        assert_eq!(capacity(&with_absence(&given, 1, off).expect("a valid day")), minutes - 10, "{off:?}");
        given.technicians[1].max_paid_minutes = 300;
        assert_eq!(capacity(&with_absence(&given, 1, off).expect("a valid day")), 300.min(minutes - 10), "{off:?}");
        let mut undone = changed;
        undone.technicians[1] = day.technicians[1].clone();
        assert_eq!(undone, day);
    }
    assert!(with_absence(&day, 6, hours(9, 10)).is_err());
    assert!(with_absence(&day, 1, hours(10, 10)).is_err());
}

/// A technician is on the way home from a job two hours away, and the next job is close to it. Lunch, when there is one,
/// is planned for the return, the last minute it can start.
#[test]
fn whoever_drives_home_gets_there_before_the_next_job() {
    let leg = |minutes| Some(Leg { minutes, meters: 1_000 });
    let lunch =
        Lunch { window: Span { start: 600 * 60, end: 670 * 60 }, minutes: 30, order: LunchOrder::LunchThenDrive };
    for (lunch, leaves) in [(None, 641), (Some(lunch), 670)] {
        let who = Technician { lunch, route: vec![0], ..technician(0, Span { start: 480 * 60, end: 1_020 * 60 }) };
        let day = Day {
            version: VERSION,
            name: "far away".into(),
            rates: RATES,
            arrival_buffer: None,
            technicians: vec![who],
            visits: vec![visit(0, 30, 480, 540), visit(1, 10, 540, 700)],
            onward: vec![vec![leg(10), leg(10)], vec![None, leg(5)], vec![leg(5), None]],
            homeward: vec![vec![leg(120)], vec![leg(10)]],
        };
        let problem = Problem::new(&day).expect("a valid day");
        let route = PlannedRoute::new(&problem, 0, &[0], &solve(&problem, 0, &[0]).expect("a timing"));
        assert_eq!((route.trips[0].returned, route.lunch), (640 * 60, lunch.map(|_| 640 * 60)));
        let mut plan =
            Plan { routes: vec![route], unassigned: vec![1], cost_cents: 0, overtime_minutes: 0, buffer_seconds: 0 };
        claim(&day, &mut plan);
        let later = in_progress(&day, &plan, 560 * 60).expect("a day in progress");
        let both = solve(&Problem::new(&later).expect("a valid day"), 0, &[0, 1]).expect("a timing");
        let departures: Vec<i64> = both.trips.iter().map(|trip| trip.departure / 60).collect();
        assert_eq!(departures, [480, leaves]);
    }
}

#[test]
fn a_moment_between_two_minutes_is_refused() {
    let day = (0..).map(town_day).find(|day| day.arrival_buffer.is_none()).expect("a day without a buffer");
    let (_, plan) = searched(&day, 100).expect("a plan");
    assert!(in_progress(&day, &plan, 690 * 60).is_ok());
    assert!(in_progress(&day, &plan, 690 * 60 + 1).is_err());
    // The plan still holds on a day with a window that ends between two minutes, but nothing can be fixed to a minute.
    let mut between = day.clone();
    between.visits[0].window.end += 30;
    assert_eq!(check(&between, &plan), Ok(()));
    assert!(in_progress(&between, &plan, 690 * 60).is_err());
    let mut wrong = plan;
    wrong.cost_cents += 1;
    assert!(in_progress(&day, &wrong, 690 * 60).is_err());
}

/// The changed day would have the technician leave just in time, so that the hour before would be forgotten.
#[test]
fn a_past_that_the_engine_would_not_plan_is_refused() {
    let mut refused = 0;
    for seed in 0..20 {
        let day = town_day(seed);
        let (_, plan) = searched(&day, 100).expect("a plan");
        for index in 0..plan.routes.len() {
            let mut early = plan.clone();
            let Some(trip) = early.routes[index].trips.first_mut() else { continue };
            trip.departure -= 600;
            let departure = trip.departure;
            claim(&day, &mut early);
            if check(&day, &early).is_ok() {
                let message = in_progress(&day, &early, departure + 60).expect_err("another past").to_string();
                assert!(message.contains(&day.technicians[index].id), "{message}");
                in_progress(&day, &early, departure).expect("nothing has happened yet");
                refused += 1;
            }
        }
    }
    assert!(refused > 20, "{refused}");
}
