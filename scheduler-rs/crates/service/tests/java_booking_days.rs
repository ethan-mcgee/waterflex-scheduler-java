//! Every made-up request for offers in `fixtures/booking-days.jsonl` means the same to this service as to the Java
//! scheduler, and both go on in the same way with what was stored of its dates before. Java's `BookingDayFixtureTest` keeps
//! the file equal to what Java does.

mod made_up;

use made_up::{lines, points, rightly_refused};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use service::answer::{Answer, Problem, SkippedTechnicianDay};
use service::booking::offers::{OfferSet, OffersRequest};
use service::booking::reconcile::{Ending, HostDay, Reconciled};
use service::booking::state::DayState;
use service::draft::Draft;
use service::facts::TechnicianDayVersion;
use service::json::{self, Invalid};
use service::request::digest;
use service::time::{Date, Instant};
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct Case {
    name: String,
    body: String,
    now: String,
    /// What was stored of some of the dates.
    stored: BTreeMap<String, String>,
    status: u16,
    answer: String,
    /// Another answer, which Java has stored.
    offers: String,
}

/// What a request says.
#[derive(Serialize)]
struct Facts {
    digest: String,
    place: String,
    skipped: Vec<SkippedTechnicianDay>,
    days: Vec<Day>,
}

/// What becomes of a date: as it is, and when its held slots do not fit any more. Nothing when the stored state cannot be
/// read.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Day {
    date: Date,
    outdated: Option<Vec<TechnicianDayVersion>>,
    next: Option<Next>,
    without_holds: Option<Next>,
}

/// What the scheduler goes on with, and the facts of every visit in its routes.
#[derive(Serialize)]
struct Next {
    state: DayState,
    ended: BTreeMap<String, Ending>,
    routes: BTreeMap<String, Vec<String>>,
}

/// What this service makes of a request, and why it cannot read some of the stored states.
fn understood(case: &Case) -> Result<(Facts, BTreeMap<String, String>), Problem> {
    let request = OffersRequest::read(&case.body)?;
    let points = points(request.addresses());
    let (place, drafts) = request.facts(&points)?;
    let now = Instant::parse(&case.now).expect("an instant");
    let mut unreadable = BTreeMap::new();
    let days = drafts.iter().map(|draft| {
        let date = draft.date();
        let stored = case.stored.get(&date.to_string()).map(|text| json::read(text, DayState::read)).transpose();
        match stored {
            Ok(stored) => day(draft, stored, &request.job.id, now),
            Err(Invalid(what)) => {
                unreadable.insert(date.to_string(), what);
                Day { date, outdated: None, next: None, without_holds: None }
            }
        }
    });
    let facts = Facts {
        digest: digest(&json::write(&request)),
        place: place.to_string(),
        days: days.collect(),
        skipped: drafts.iter().flat_map(Draft::skipped).cloned().collect(),
    };
    Ok((facts, unreadable))
}

fn day(draft: &Draft, stored: Option<DayState>, job: &str, now: Instant) -> Day {
    let (host, date) = (HostDay::from(draft), draft.date());
    let outdated = stored.as_ref().map_or_else(Vec::new, |stored| host.outdated(stored, date, now));
    let reconciled = host.reconcile(stored, Some(job), now);
    let without_holds = host.without_holds(reconciled.clone());
    Day {
        date,
        outdated: Some(outdated),
        next: Some(next(draft, reconciled)),
        without_holds: Some(next(draft, without_holds)),
    }
}

fn next(host: &Draft, Reconciled { state, ended }: Reconciled) -> Next {
    assert_eq!(state.check(), Ok(()));
    let written = json::write(&state);
    assert_eq!(json::read(&written, DayState::read).as_ref(), Ok(&state), "{written}");
    let draft = state.arrange(host).expect("the same technicians and appointments");
    let routes = draft.routes().map(|(seat, stops)| {
        let stops = stops.iter().map(|stop| {
            let (window, point) = (stop.window, stop.point);
            format!("{} {} {} {} {} {point}", stop.id, stop.service, stop.minutes, window.start, window.end)
        });
        (seat.day.technician_id.clone(), stops.collect())
    });
    let routes = routes.collect();
    Next { ended, routes, state }
}

/// What a request means without what each scheduler says in its own way: the order in which technician-days are skipped and
/// a message names their places, and which of several technician-days it names whose appointments are in no order.
fn told(answer: &str) -> Value {
    let mut answer: Value = serde_json::from_str(answer).expect("JSON");
    if let Some(skipped) = answer.get_mut("skipped").and_then(Value::as_array_mut) {
        for day in skipped.iter_mut() {
            let message = day["message"].as_str().expect("a text").replace("to offer", "to include");
            let mut words: Vec<&str> = message.split([' ', ',', ';']).collect();
            words.sort_unstable();
            day["message"] = words.into();
        }
        skipped.sort_by_key(|day| (day["serviceDate"].to_string(), day["technicianId"].to_string()));
    }
    if let Some(message) = answer.get_mut("message") {
        let disorder = " has appointments whose sequence and plannedStart disagree";
        if message.as_str().is_some_and(|message| message.ends_with(disorder)) {
            *message = disorder.into();
        }
    }
    answer
}

/// Whether both schedulers go on in the same way with every date. This one does not read a few things that Java takes: a
/// value of a type that the contract does not allow, and appointments from before that no host can have had.
fn same_days(mut java: Value, mut rust: Value, unreadable: &BTreeMap<String, String>) -> bool {
    for (java, rust) in
        java["days"].as_array_mut().into_iter().flatten().zip(rust["days"].as_array_mut().expect("days"))
    {
        let why = unreadable.get(java["date"].as_str().expect("a date"));
        if java["next"].is_object()
            && why.is_some_and(|what| what.starts_with("Expected ") || what.contains(" unwritten.before "))
        {
            java.take();
            rust.take();
        }
    }
    java == rust
}

#[test]
fn goes_on_with_every_day_as_java_does() {
    let text = lines("booking-days.jsonl");
    let (mut asked, mut wrong, mut answers) = (0, Vec::new(), BTreeMap::new());
    for case in text.lines() {
        let case: Case = serde_json::from_str(case).expect("a fixture");
        let (status, text, unreadable) = match understood(&case) {
            Ok((facts, unreadable)) => (200, json::write(&facts), unreadable),
            Err(problem) => (problem.error.status(), json::write(&problem), BTreeMap::new()),
        };
        let same = match status {
            400 => rightly_refused(case.status, &text),
            200 if case.status == 200 => text == case.answer || same_days(told(&case.answer), told(&text), &unreadable),
            _ => status == case.status && told(&text) == told(&case.answer),
        };
        asked += 1;
        *answers.entry(status).or_insert(0) += 1;
        if !same {
            let Case { name, body, now, stored, status: java, answer, .. } = case;
            wrong.push(format!(
                "{name} at {now}: {body}\n stored {stored:?}\n java {java} {answer}\n rust {status} {text}\n {unreadable:?}"
            ));
        }
    }
    assert!(wrong.is_empty(), "{} of {asked} requests differ:\n{}", wrong.len(), wrong.join("\n"));
    assert_eq!(answers.keys().copied().collect::<Vec<u16>>(), [200, 400, 422]);
}

#[test]
fn reads_and_writes_the_offers_that_java_stored() {
    for case in lines("booking-days.jsonl").lines() {
        let Case { name, offers, .. } = serde_json::from_str(case).expect("a fixture");
        let read = Answer::<OfferSet>::read(201, &offers).expect("offers");
        assert_eq!(json::write(&read), offers, "{name}");
    }
}
