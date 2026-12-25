//! The booking search against brute force on small days: every arrangement within reach, with the job in every place and
//! window. The oracle builds each day anew from its facts, one for every window, and times whole days.

mod common;

use common::{RATES, booking_date, technician, visit};
use engine::booking::{Date, Found, Offer, Reach, Slot, offer, search};
use engine::checker::check;
use engine::cost::cents;
use engine::day::{Day, Leg, Rates, Span, Technician, VERSION};
use engine::fairness::Share;
use engine::problem::Problem;
use engine::timing::solve;
use std::cell::Cell;
use std::collections::{BTreeSet, HashMap};

type Routes = Vec<Vec<usize>>;

/// Cost, buffer and paid minutes.
type Used = (i64, i64, i64);

/// A day with a memory of the routes it was asked for.
struct Timer {
    problem: Problem,
    known: HashMap<(usize, Vec<usize>), Option<Used>>,
}

impl Timer {
    fn new(day: &Day) -> Self {
        Self { problem: Problem::new(day).expect("a valid day"), known: HashMap::new() }
    }

    fn route(&mut self, who: usize, visits: &[usize]) -> Option<Used> {
        let Self { problem, known } = self;
        *known
            .entry((who, visits.to_vec()))
            .or_insert_with(|| solve(problem, who, visits).map(|timing| (timing.cost, timing.buffer, timing.paid)))
    }

    /// The cents and the buffer of a whole day.
    fn day(&mut self, routes: &Routes) -> Option<(i64, i64)> {
        let mut whole = (0, 0);
        for (who, visits) in routes.iter().enumerate() {
            let (cost, buffer, _) = self.route(who, visits)?;
            whole = (whole.0 + cost, whole.1 + buffer);
        }
        Some((cents(whole.0), whole.1))
    }
}

fn standing(date: &Date) -> Routes {
    date.day.technicians.iter().map(|who| who.route.clone()).collect()
}

fn appointments(date: &Date, routes: &Routes) -> Routes {
    let only = |visits: &Vec<usize>| visits.iter().copied().filter(|visit| !date.held.contains(visit)).collect();
    routes.iter().map(only).collect()
}

/// Every arrangement one move away, whether or not it holds.
fn around(problem: &Problem, routes: &Routes) -> Vec<Routes> {
    let mut all = Vec::new();
    for from in 0..routes.len() {
        for index in 0..routes[from].len() {
            let mut without = routes.clone();
            let visit = without[from].remove(index);
            for to in 0..routes.len() {
                for position in 0..=without[to].len() {
                    let mut moved = without.clone();
                    moved[to].insert(position, visit);
                    all.push(moved);
                }
                for position in 0..routes[to].len() {
                    let mut swapped = routes.clone();
                    swapped[from][index] = routes[to][position];
                    swapped[to][position] = visit;
                    all.push(swapped);
                }
            }
            for end in index + 1..=routes[from].len() {
                let mut turned = routes.clone();
                turned[from][index..end].reverse();
                all.push(turned);
            }
        }
    }
    all.retain(|routes| (0..routes.len()).all(|who| routes[who].iter().all(|&visit| problem.qualified(who, visit))));
    all
}

/// Every arrangement that holds, with the held slots and without them, up to this many moves away.
fn within(date: &Date, moves: usize) -> BTreeSet<Routes> {
    let timer = &mut Timer::new(&date.day);
    let mut holds = |routes: &Routes| timer.day(routes).is_some() && timer.day(&appointments(date, routes)).is_some();
    let problem = Problem::new(&date.day).expect("a valid day");
    let mut all = BTreeSet::from([standing(date)]);
    let mut last = all.clone();
    for _ in 0..moves {
        let next: BTreeSet<Routes> = last.iter().flat_map(|routes| around(&problem, routes)).collect();
        last = next.into_iter().filter(|routes| !all.contains(routes) && holds(routes)).collect();
        all.extend(last.iter().cloned());
    }
    if holds(&standing(date)) { all } else { BTreeSet::new() }
}

/// The day with the window of its first copy of the job there.
fn promised(date: &Date, start: i64) -> Day {
    let mut day = date.day.clone();
    let job = day.visits.len() - date.copies;
    let window = &mut day.visits[job].window;
    *window = Span { start, end: start + window.end - window.start };
    day
}

type Best = (i64, Share, usize, usize);

/// The best place for the job in a window over these arrangements.
fn best(date: &Date, start: i64, arrangements: &BTreeSet<Routes>) -> Option<Best> {
    let timer = &mut Timer::new(&promised(date, start));
    let (job, before) = (date.day.visits.len() - date.copies, standing(date));
    let (own, spared) = timer.day(&before).expect("a day that holds");
    let mut best: Option<Best> = None;
    for routes in arrangements {
        for who in 0..routes.len() {
            if !timer.problem.qualified(who, job) {
                continue;
            }
            for position in 0..=routes[who].len() {
                let mut with = routes.clone();
                with[who].insert(position, job);
                let Some((cents, buffer)) = timer.day(&with) else { continue };
                let confirmed = appointments(date, &with);
                if buffer > spared || timer.day(&confirmed).is_none() {
                    continue;
                }
                let changed = (0..routes.len()).filter(|&who| with[who] != before[who]);
                let share = |who: usize| Share {
                    paid: timer.route(who, &confirmed[who]).expect("a route that holds").2,
                    capacity: timer.problem.technicians[who].capacity,
                };
                let busiest = changed.collect::<Vec<_>>().into_iter().map(share).max().expect("the job's technician");
                let found = (cents - own, busiest, who, position);
                if best.is_none_or(|best| found < best) {
                    best = Some(found);
                }
            }
        }
    }
    best
}

fn place(slot: &Slot) -> Best {
    (slot.cents, slot.busiest, slot.technician, slot.position)
}

/// Rates at which every day costs the same.
const FREE: Rates = Rates { regular_hourly: 0, overtime_hourly: 0, mileage_per_mile: 0 };

/// Everything the oracle looks at.
const ALL: Reach = Reach { technicians: 9, moves: 2, kept: usize::MAX, arrangements: usize::MAX };

fn once(date: &Date, reach: Reach) -> Found {
    let mut found = search(std::slice::from_ref(date), reach, || false).expect("a date that holds");
    assert!(found[0].finished);
    found.remove(0)
}

/// What the days of a test showed, so that it cannot pass without looking at anything.
#[derive(Debug, Default)]
struct Seen {
    windows: usize,
    empty: usize,
    moved: usize,
    only_moved: usize,
    held: usize,
}

fn compare(seeds: std::ops::Range<u64>) {
    let mut seen = Seen::default();
    for seed in seeds {
        let mut date = booking_date(seed);
        if seed % 4 == 0 {
            // Fairness is all that is left to decide.
            date.day.rates = FREE;
        }
        let date = &date;
        let (as_it_stands, moved) = (within(date, 0), within(date, ALL.moves));
        let found = once(date, ALL);
        assert_eq!(found.windows.len(), date.starts.len());
        for (&start, slots) in date.starts.iter().zip(&found.windows) {
            let (first, any) = (best(date, start, &as_it_stands), best(date, start, &moved));
            let name = format!("{} at {start}", date.day.name);
            assert_eq!(slots.first().map(place), any, "the best place in {name}");
            let still = slots.iter().find(|slot| slot.routes == standing(date));
            assert_eq!(still.map(place), first, "the best place without a move in {name}");
            assert!(slots.iter().all(|slot| moved.contains(&slot.routes)), "the arrangements in {name}");
            assert_eq!(slots.len(), usize::from(first.is_some()) + usize::from(any != first), "the places in {name}");
            seen.windows += 1;
            seen.empty += usize::from(any.is_none());
            seen.moved += usize::from(any != first);
            seen.only_moved += usize::from(first.is_none() && any.is_some());
            seen.held += usize::from(any.is_some() && !date.held.is_empty());
        }
    }
    println!("{seen:?}");
    let Seen { windows, empty, moved, only_moved, held } = seen;
    assert!(windows - empty > 100 && empty > 20 && moved > 20 && only_moved > 5 && held > 20, "too little to see");
}

// Over different dates, so that they run side by side.
#[test]
fn finds_the_best_place_in_every_window_1() {
    compare(0..200);
}
#[test]
fn finds_the_best_place_in_every_window_2() {
    compare(200..400);
}
#[test]
fn finds_the_best_place_in_every_window_3() {
    compare(400..600);
}
#[test]
fn finds_the_best_place_in_every_window_4() {
    compare(600..800);
}

/// The rule for choosing offers in its plainest form: every candidate day is built and timed as a whole.
fn chosen(dates: &[Date], found: &[Found], most: usize) -> Vec<(usize, i64, usize, i64)> {
    let mut slots: Vec<(Best, usize, i64, &Slot)> = Vec::new();
    for (number, found) in found.iter().enumerate() {
        for (&start, window) in dates[number].starts.iter().zip(&found.windows) {
            slots.extend(window.iter().map(|slot| (place(slot), number, start, slot)));
        }
    }
    slots.sort_by_key(|&((cents, busiest, technician, position), number, start, _)| {
        (cents, busiest, number, start, technician, position)
    });
    let mut offers: Vec<(usize, i64, usize, i64)> = Vec::new();
    let mut days: HashMap<usize, (Day, Routes, usize)> = HashMap::new();
    for ((cents, _, technician, position), number, start, slot) in slots {
        if offers.len() == most || offers.iter().any(|&(date, at, ..)| (date, at) == (number, start)) {
            continue;
        }
        let first = dates[number].day.visits.len() - dates[number].copies;
        let empty = || (dates[number].day.clone(), slot.routes.clone(), first);
        let (mut day, mut routes, copy) = days.get(&number).cloned().unwrap_or_else(empty);
        let others: Routes =
            routes.iter().map(|visits| visits.iter().copied().filter(|&visit| visit < first).collect()).collect();
        if others != slot.routes || copy == day.visits.len() {
            continue;
        }
        let at = match slot.routes[technician].get(position) {
            Some(next) => routes[technician].iter().position(|visit| visit == next).expect("the same visits"),
            None => routes[technician].len(),
        };
        routes[technician].insert(at, copy);
        let window = &mut day.visits[copy].window;
        *window = Span { start, end: start + window.end - window.start };
        if Timer::new(&day).day(&routes).is_some() {
            days.insert(number, (day, routes, copy + 1));
            offers.push((number, start, technician, cents));
        }
    }
    offers
}

#[test]
fn chooses_offers_that_can_be_held_together() {
    let (mut offered, mut shared, mut dropped) = (0, 0, 0);
    for seed in 0..400 {
        let mut dates: Vec<Date> = (0..1 + seed % 3).map(|date| booking_date(1_000 + seed * 3 + date)).collect();
        if seed % 8 == 0 {
            // Between two dates that are the same the earlier one is offered first.
            dates.push(dates[0].clone());
        }
        let found = search(&dates, Reach::default(), || false).expect("dates that hold");
        for most in [1, 2, 4] {
            let offers = offer(&dates, &found, most).expect("days that hold");
            let short = |offer: &Offer| (offer.date, offer.start, offer.technician, offer.cents);
            let list: Vec<_> = offers.offers.iter().map(short).collect();
            assert_eq!(list, chosen(&dates, &found, most), "{} with {most} offers", dates[0].day.name);
            for (&number, plan) in &offers.days {
                let mut day = dates[number].day.clone();
                let copies: Vec<&Offer> = offers.offers.iter().filter(|offer| offer.date == number).collect();
                for &&Offer { start, visit, .. } in &copies {
                    let window = &mut day.visits[visit].window;
                    *window = Span { start, end: start + window.end - window.start };
                }
                assert_eq!(check(&day, plan), Ok(()), "{}", day.name);
                let order = plan.order();
                assert!(copies.iter().all(|offer| order[offer.technician].contains(&offer.visit)), "{}", day.name);
                assert_eq!(plan.unassigned.len(), dates[number].copies - copies.len(), "{}", day.name);
                shared += usize::from(copies.len() > 1);
            }
            offered += list.len();
            let windows = found.iter().flat_map(|found| &found.windows).filter(|slots| !slots.is_empty()).count();
            dropped += usize::from(list.len() < most.min(windows));
        }
    }
    println!(
        "{offered} offers, {shared} days with more than one, {dropped} lists cut short by windows that do not fit"
    );
    assert!(offered > 1_000 && shared > 100 && dropped > 20, "too little to see");
}

#[test]
fn keeps_to_its_limits_and_finds_no_less_with_more() {
    let (mut more_arrangements, mut more_moves) = (0, 0);
    for seed in 0..150 {
        let date = &booking_date(2_000 + seed);
        let cheapest = |reach: Reach| -> Vec<Option<i64>> {
            once(date, reach).windows.iter().map(|slots| slots.first().map(|slot| slot.cents)).collect()
        };
        let steps =
            [Reach::default().standing(), Reach { arrangements: 20, moves: 1, ..ALL }, Reach { moves: 1, ..ALL }, ALL];
        let [standing, few, one, all] = steps.map(cheapest);
        let no_worse = |less: &[Option<i64>], more: &[Option<i64>]| {
            less.iter().zip(more).all(|(less, more)| less.is_none() || more.is_some() && more <= less)
        };
        assert!(no_worse(&standing, &few) && no_worse(&few, &one) && no_worse(&one, &all), "{}", date.day.name);
        more_arrangements += usize::from(few != one);
        more_moves += usize::from(one != all);
    }
    assert!(more_arrangements > 5 && more_moves > 5, "{more_arrangements} and {more_moves} say too little");
}

/// The first pass of a search: no visit moves. A whole search tells the same places after the better ones it found.
#[test]
fn weighs_the_day_as_it_stands_first() {
    let mut better = 0;
    for seed in 0..100 {
        let date = &booking_date(4_000 + seed);
        let (first, whole) = (once(date, Reach::default().standing()), once(date, Reach::default()));
        assert!(first.finished);
        for (first, whole) in first.windows.iter().zip(&whole.windows) {
            let still: Vec<&Slot> = whole.iter().filter(|slot| slot.routes == standing(date)).collect();
            assert_eq!(first.iter().collect::<Vec<_>>(), still, "{}", date.day.name);
            assert!(whole.len() <= 2 && still.first().is_none_or(|&still| Some(still) == whole.last()));
            better += usize::from(whole.len() == 2);
        }
    }
    assert!(better > 50, "only {better} windows are better after a move");
}

#[test]
fn a_search_that_is_stopped_at_once_has_looked_at_every_date() {
    let dates: Vec<Date> = (0..3).map(|date| booking_date(3_000 + date)).collect();
    let first = search(&dates, Reach::default().standing(), || true).expect("dates that hold");
    assert!(first.iter().all(|found| found.finished && found.windows.iter().any(|slots| !slots.is_empty())));
    let found = search(&dates, Reach::default(), || true).expect("dates that hold");
    for (found, first) in found.iter().zip(&first) {
        assert!(!found.finished);
        assert_eq!((&found.windows, &found.shortlist), (&first.windows, &first.shortlist));
    }
}

/// So one with many arrangements does not keep the others from being looked at.
#[test]
fn the_dates_take_turns() {
    let dates: Vec<Date> = (0..3).map(|date| booking_date(3_000 + date)).collect();
    let after = |arrangements: usize| Reach { arrangements, ..Reach::default() };
    for weighed in 0..=7 {
        let asked = Cell::new(0);
        // It asks before every round of the three dates and before every arrangement.
        let stop = || {
            asked.set(asked.get() + 1);
            asked.get() > weighed + weighed / 3 + 1
        };
        let found = search(&dates, Reach::default(), stop).expect("dates that hold");
        for (date, found) in found.iter().enumerate() {
            let turns = (weighed + 2 - date) / 3;
            let alone = search(&dates[date..=date], after(1 + turns), || false).expect("dates that hold");
            assert_eq!(found.windows, alone[0].windows, "date {date} after {weighed}");
        }
    }
}

#[test]
fn a_date_with_nothing_to_offer_is_finished_at_once() {
    let mut closed = booking_date(2);
    closed.starts.clear();
    let mut unable = booking_date(2);
    let job = unable.day.visits.len() - 1;
    unable.day.visits[job].service = "nobody does this".into();
    let found = search(&[closed, unable], Reach::default(), || true).expect("dates that hold");
    assert!(found.iter().all(|found| found.finished && found.windows.iter().all(Vec::is_empty)));
    assert!(offer(&[booking_date(2)], &found[..1], 4).expect("no offers").offers.is_empty());
}

#[test]
fn stops_when_told_and_keeps_what_it_has() {
    let dates: Vec<Date> = (0..4).map(|date| booking_date(3_000 + date)).collect();
    let whole = search(&dates, Reach::default(), || false).expect("dates that hold");
    assert!(whole.iter().all(|found| found.finished));
    let mut finished = Vec::new();
    for calls in 0..3_000 {
        let asked = Cell::new(0);
        let stop = || {
            asked.set(asked.get() + 1);
            asked.get() > calls
        };
        let found = search(&dates, Reach::default(), stop).expect("dates that hold");
        for (found, whole) in found.iter().zip(&whole) {
            assert_eq!(found.shortlist, whole.shortlist);
            for (slots, best) in found.windows.iter().zip(&whole.windows) {
                assert!(
                    slots.first().is_none_or(|slot| place(slot) >= place(&best[0])),
                    "nothing beats the whole search"
                );
                if found.finished {
                    assert_eq!(slots, best);
                }
            }
        }
        offer(&dates, &found, 4).expect("offers from what was found");
        finished.push(found.iter().filter(|found| found.finished).count());
    }
    assert!(
        finished[0] == 0 && finished.is_sorted() && finished.contains(&2) && finished.ends_with(&[4]),
        "{finished:?}"
    );
}

/// Two technicians leave from the same place, one with a visit close to the job and one with nothing to do.
#[test]
fn fairness_decides_between_equal_costs_only() {
    let shift = Span { start: 480 * 60, end: 960 * 60 };
    let mut busy = technician(0, shift);
    busy.route = vec![0];
    let road = |minutes: u32| Some(Leg { minutes, meters: minutes * 1_000 });
    let day = Day {
        version: VERSION,
        name: "pair".into(),
        rates: RATES,
        arrival_buffer: None,
        technicians: vec![busy, technician(1, shift)],
        visits: vec![visit(0, 60, 540, 600), visit(1, 30, 600, 720)],
        onward: vec![vec![road(30); 2], vec![road(30); 2], vec![road(5); 2], vec![road(5); 2]],
        homeward: vec![vec![road(30); 2]; 2],
    };
    let mut date = Date { day, copies: 1, held: Vec::new(), starts: vec![600 * 60], detours: vec![Some(0); 2] };
    let slot = once(&date, Reach::default()).windows[0][0].clone();
    assert_eq!((slot.technician, slot.busiest), (0, Share { paid: 155, capacity: 480 }), "the way is shorter");
    date.day.rates = FREE;
    let slot = once(&date, Reach::default()).windows[0][0].clone();
    assert_eq!((slot.technician, slot.busiest), (1, Share { paid: 90, capacity: 480 }), "the day is emptier");
}

/// The technicians whose visits may move, by hand: a detour counts first, then how rare the work is, then the time left.
#[test]
fn looks_at_the_most_promising_technicians_first() {
    let mut date = booking_date(0);
    let day = &mut date.day;
    let who = day.technicians[0].clone();
    let six = |id: usize| Technician {
        id: format!("t{id}"),
        services: vec!["s".into()],
        route: Vec::new(),
        max_paid_minutes: 400 + id as i64,
        ..who.clone()
    };
    day.technicians = (0..6).map(six).collect();
    day.technicians[5].services.push("rare".into());
    day.visits.truncate(1);
    day.visits[0].service = "s".into();
    (day.onward, day.homeward) = (vec![vec![None]; 7], vec![vec![None; 6]]);
    (date.copies, date.held) = (1, Vec::new());
    let shortlist = |date: &Date, technicians: usize| once(date, Reach { technicians, ..Reach::default() }).shortlist;
    date.detours = vec![Some(500), Some(300), None, Some(300), Some(100), Some(500)];
    // Nobody is busy, so the first technician leads; of two with the same detour, the one with more time comes first.
    assert_eq!(shortlist(&date, 9), [0, 4, 3, 1, 5, 2]);
    assert_eq!(shortlist(&date, 3), [0, 4, 3]);
    // Without regular time there is nothing to offer, and without the skill the job goes to nobody.
    date.day.technicians[4].max_paid_minutes = 0;
    assert_eq!(shortlist(&date, 9), [0, 3, 1, 5, 2]);
    let idle = date.day.technicians[0].max_paid_minutes;
    date.day.technicians[0].max_paid_minutes = 0;
    assert_eq!(shortlist(&date, 9), [1, 3, 5, 2], "nor does one without time lead");
    date.day.technicians[0].max_paid_minutes = idle;
    date.day.visits[0].service = "rare".into();
    date.day.technicians[0].services.clear();
    assert_eq!(shortlist(&date, 9), [5, 3, 1, 0, 2], "the only one who can do the job leads");
}

/// Four technicians the job takes equally far out of their way. The second has a visit of a hundred paid minutes.
#[test]
fn settles_equal_detours_by_rare_work_then_time_left_then_share() {
    let shift = Span { start: 480 * 60, end: 1_020 * 60 };
    let paid = [540, 500, 400, 300];
    let who = |id: usize| Technician { max_paid_minutes: paid[id], ..technician(id, shift) };
    let mut technicians: Vec<Technician> = (0..4).map(who).collect();
    technicians[1].route = vec![0];
    technicians[1].services.push("rare".into());
    let road = Some(Leg { minutes: 10, meters: 9_000 });
    let day = Day {
        version: VERSION,
        name: "four".into(),
        rates: RATES,
        arrival_buffer: None,
        technicians,
        visits: vec![visit(0, 80, 480, 600), visit(1, 30, 600, 720)],
        onward: vec![vec![road; 2]; 6],
        homeward: vec![vec![road; 4]; 2],
    };
    let mut date = Date { day, copies: 1, held: Vec::new(), starts: vec![600 * 60], detours: vec![Some(60); 4] };
    let shortlist = |date: &Date| once(date, Reach::default()).shortlist;
    // The first is idle and leads. The second and the third have 400 minutes left, and the third is less busy.
    assert_eq!(shortlist(&date), [0, 2, 1, 3]);
    date.day.visits[0].service = "rare".into();
    assert_eq!(shortlist(&date), [0, 1, 2, 3], "nobody else can do the second one's work");
}

#[test]
fn refuses_a_date_it_was_not_made_for() {
    let refused = |change: fn(&mut Date)| {
        let mut date = booking_date(1);
        change(&mut date);
        search(&[date], Reach::default(), || false).expect_err("a refusal").0
    };
    let contract = "a booking search takes no overtime, no locked visits and the job in no route";
    assert_eq!(refused(|date| date.day.technicians[0].max_overtime_minutes = 1), contract);
    assert_eq!(refused(|date| date.held.push(date.day.visits.len() - date.copies)), contract);
    assert_eq!(refused(|date| date.detours.clear()), contract);
    assert_eq!(refused(|date| date.copies = 0), "a booking search needs the job among the visits");
    assert_eq!(refused(|date| date.copies = 99), "a booking search needs the job among the visits");
    let job = |date: &mut Date| {
        let job = date.day.visits.len() - 1;
        date.day.technicians[0].route.push(job);
    };
    assert_eq!(refused(job), contract);
    let lock = |date: &mut Date| {
        let who = date.day.technicians.iter().position(|who| !who.route.is_empty()).expect("a visit in a route");
        date.day.technicians[who].locked = 1;
    };
    assert_eq!(refused(lock), contract);
    let late = refused(|date| {
        let who = date.day.technicians.iter().position(|who| !who.route.is_empty()).expect("a visit in a route");
        date.day.technicians[who].max_paid_minutes = 1;
    });
    assert!(late.starts_with("the route of technician t"), "{late}");
}
