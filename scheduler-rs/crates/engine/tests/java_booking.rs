//! The dates in `fixtures/bookings.jsonl` get the windows that the Java scheduler finds, at the same cost, and the same
//! offers held side by side. Java's `BookingFixtureTest` keeps the file equal to what Java says.
//!
//! Between places that cost the same, Java takes the one with the least variance of utilization and the engine the one
//! whose busiest technician is least busy. So a different place has to cost the same and be at least as fair by the
//! engine's measure, and different offers have to follow from such a tie.

use engine::booking::{Date, Reach, Slot, offer, search};
use engine::checker::PlannedRoute;
use engine::cost::cents;
use engine::day::Day;
use engine::fairness::Share;
use engine::problem::Problem;
use engine::timing::solve;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    name: String,
    most: usize,
    reach: Limits,
    dates: Vec<Searched>,
    offers: Vec<Offered>,
    days: Vec<Option<Vec<Vec<usize>>>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Limits {
    technicians: usize,
    moves: usize,
    kept: usize,
    arrangements: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Searched {
    day: Day,
    copies: usize,
    held: Vec<usize>,
    starts: Vec<i64>,
    detours: Vec<Option<i64>>,
    windows: Vec<Vec<Place>>,
}

/// A place for the job, the best first.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Place {
    cents: i64,
    technician: usize,
    position: usize,
    routes: Vec<Vec<usize>>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Offered {
    date: usize,
    start: i64,
    technician: usize,
    cents: i64,
    arrival: i64,
}

impl From<&Slot> for Place {
    fn from(slot: &Slot) -> Self {
        let &Slot { cents, technician, position, .. } = slot;
        Self { cents, technician, position, routes: slot.routes.clone() }
    }
}

/// What the engine says of a place that Java found: its cents and its share.
fn read(date: &Date, start: i64, place: &Place) -> (i64, Share) {
    let mut day = date.day.clone();
    let job = day.visits.len() - date.copies;
    let window = &mut day.visits[job].window;
    (window.start, window.end) = (start, start + window.end - window.start);
    let problem = Problem::new(&day).expect("a valid day");
    let mut with = place.routes.clone();
    with[place.technician].insert(place.position, job);
    let cost = |routes: &mut dyn Iterator<Item = &Vec<usize>>| -> i64 {
        cents(
            routes.enumerate().map(|(who, route)| solve(&problem, who, route).expect("a route that holds").cost).sum(),
        )
    };
    let changed = (0..with.len()).filter(|&who| with[who] != day.technicians[who].route);
    let share = |who: usize| {
        let confirmed: Vec<usize> = with[who].iter().copied().filter(|visit| !date.held.contains(visit)).collect();
        let paid = solve(&problem, who, &confirmed).expect("a route that holds").paid;
        Share { paid, capacity: problem.technicians[who].capacity }
    };
    let busiest = changed.map(share).max().expect("the technician who does the job");
    let own = cost(&mut day.technicians.iter().map(|who| &who.route));
    (cost(&mut with.iter()) - own, busiest)
}

/// Why these places are not as good as Java's, or `None` when they are: as cheap, and where they are other places also
/// at least as fair by the engine's measure.
fn worse(date: &Date, start: i64, java: &[Place], rust: &[Slot]) -> Option<&'static str> {
    let own: Vec<Place> = rust.iter().map(Place::from).collect();
    let least = |places: &[Place]| places.iter().map(|place| place.cents).min();
    if least(java) != least(&own) {
        return Some("another cost");
    }
    let standing: Vec<Vec<usize>> = date.day.technicians.iter().map(|who| who.route.clone()).collect();
    let still = |places: &[Place]| places.iter().find(|place| place.routes == standing).map(|place| place.cents);
    if still(java).zip(still(&own)).is_some_and(|(java, own)| java != own) {
        return Some("another cost without a move");
    }
    java.iter().filter(|place| !own.contains(place)).find_map(|place| {
        let (cents, busiest) = read(date, start, place);
        let theirs = (cents, busiest, place.technician, place.position);
        let good = |slot: &Slot| (slot.cents, slot.busiest, slot.technician, slot.position) <= theirs;
        if cents != place.cents {
            Some("another opinion of what Java's place costs")
        } else {
            (!rust.iter().any(good)).then_some("Java's place is better")
        }
    })
}

#[test]
fn finds_the_windows_that_java_finds() {
    // Another file, such as a larger set written for one run, can be named in the environment.
    let committed = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/bookings.jsonl");
    let file = std::env::var("ENGINE_FIXTURES").unwrap_or_else(|_| committed.into());
    let text = std::fs::read_to_string(&file).expect("the fixture file");
    let (mut windows, mut empty, mut moved, mut tied) = (0, 0, 0, 0);
    let (mut lists, mut offered, mut tied_lists) = (0, 0, 0);
    let mut wrong = Vec::new();
    for line in text.lines() {
        let Case { name, most, reach, dates, offers, days } = serde_json::from_str(line).expect("a fixture");
        let Limits { technicians, moves, kept, arrangements } = reach;
        let reach = Reach { technicians, moves, kept, arrangements };
        let (dates, expected): (Vec<Date>, Vec<Vec<Vec<Place>>>) = dates
            .into_iter()
            .map(|Searched { day, copies, held, starts, detours, windows }| {
                (Date { day, copies, held, starts, detours }, windows)
            })
            .unzip();
        let found = search(&dates, reach, || false).expect("dates that hold");
        let mut all_the_same = true;
        for ((date, found), expected) in dates.iter().zip(&found).zip(&expected) {
            assert!(found.finished && found.windows.len() == expected.len(), "{name}");
            for ((&start, java), rust) in date.starts.iter().zip(expected).zip(&found.windows) {
                let same = java.iter().cloned().eq(rust.iter().map(Place::from));
                if let Some(why) = worse(date, start, java, rust) {
                    wrong.push(format!("{} at {start}: {why}\n  Java {java:?}\n  Rust {rust:?}", date.day.name));
                }
                windows += 1;
                empty += usize::from(rust.is_empty());
                moved += usize::from(rust.len() > 1);
                tied += usize::from(!same);
                all_the_same &= same;
            }
        }
        let chosen = offer(&dates, &found, most).expect("days that hold");
        let arrival = |offer: &engine::booking::Offer| {
            let route: &PlannedRoute = &chosen.days[&offer.date].routes[offer.technician];
            let visits = route.trips.iter().flat_map(|trip| trip.visits.iter().zip(&trip.arrivals));
            *visits.into_iter().find(|&(&visit, _)| visit == offer.visit).expect("the held slot").1
        };
        let list: Vec<Offered> = chosen
            .offers
            .iter()
            .map(|offer| {
                let &engine::booking::Offer { date, start, technician, cents, .. } = offer;
                Offered { date, start, technician, cents, arrival: arrival(offer) }
            })
            .collect();
        let routes: Vec<Option<Vec<Vec<usize>>>> =
            (0..dates.len()).map(|date| chosen.days.get(&date).map(engine::checker::Plan::order)).collect();
        lists += 1;
        offered += list.len();
        if (&list, &routes) != (&offers, &days) {
            tied_lists += 1;
            // With the same places to choose from, the lists part where two offers cost the same.
            let parted = offers.iter().zip(&list).find(|(java, rust)| java != rust);
            if all_the_same && parted.is_none_or(|(java, rust)| java.cents != rust.cents) {
                wrong.push(format!("{name}: other offers\n  Java {offers:?} {days:?}\n  Rust {list:?} {routes:?}"));
            }
        }
    }
    println!(
        "{windows} windows, {empty} without a place, {moved} better after a move, {tied} with another place at the same cost"
    );
    println!("{lists} lists with {offered} offers, {tied_lists} different after a tie");
    assert!(wrong.is_empty(), "{} differences:\n{}", wrong.len(), wrong.join("\n"));
    assert!(windows - empty > 500 && empty > 100 && moved > 100 && offered > 200, "the fixtures say too little");
    assert!(tied * 10 < windows && tied_lists * 5 < lists, "too many ties to compare the rest");
}
