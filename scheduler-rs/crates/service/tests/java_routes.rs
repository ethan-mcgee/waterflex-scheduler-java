//! Every made-up request in `fixtures/routes.jsonl` to evaluate routes, to draw them or to find places for a job in them
//! gets the answer that the Java scheduler gives it. Java's `RouteFixtureTest` keeps the file equal to what Java answers.

mod made_up;

use made_up::{lines, locate, points, rightly_refused, road};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use service::answer::{Problem, SkippedTechnicianDay};
use service::calculate::Failed;
use service::draft::{Point, Road};
use service::evaluate::{EvaluationRequest, evaluate};
use service::geometry::{Drawing, sketches};
use service::insert::{InsertionDay, InsertionRequest, Insertions, insertions};
use service::json;
use service::roads::Drawn;
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;

const MAP: &str = "made-up";

#[derive(Deserialize)]
struct Case {
    name: String,
    call: String,
    body: String,
    status: u16,
    answer: String,
}

/// What the service answers on the made-up roads.
fn answer(case: &Case) -> (u16, String) {
    let found = match case.call.as_str() {
        "evaluate" => timed(&case.body),
        "geometry" => drawn(&case.body),
        "insertions" => placed(&case.body),
        other => panic!("{}: there is no call {other}", case.name),
    };
    found.unwrap_or_else(|problem| (problem.error.status(), json::write(&problem)))
}

fn found(answer: &impl Serialize) -> (u16, String) {
    (200, json::write(answer))
}

fn refused(failed: Failed) -> Problem {
    match failed {
        Failed::Facts(problem) => problem,
        Failed::Broken(what) => panic!("{what}"),
    }
}

fn timed(body: &str) -> Result<(u16, String), Problem> {
    let request = EvaluationRequest::read(body)?;
    evaluate(&request, &points(&request.snapshot), road).map(|evaluation| found(&evaluation)).map_err(refused)
}

fn drawn(body: &str) -> Result<(u16, String), Problem> {
    let request = EvaluationRequest::read(body)?;
    let (sketches, skipped_technician_days) = sketches(&request, &points(&request.snapshot))?;
    let along = |path: &[Point]| path.windows(2).map(|ends| line(ends[0], ends[1])).collect();
    let routes = sketches.into_iter().map(|sketch| {
        let roads = sketch.paths().map(along).collect();
        sketch.drawn(roads)
    });
    Ok(found(&Drawing { routing_identity: MAP.into(), routes: routes.collect(), skipped_technician_days }))
}

/// The straight line that Java's test draws for a road, even for one that is missing.
fn line(from: Point, to: Point) -> Drawn {
    let position = |point: Point| {
        let (lat, lng) = point.degrees();
        [lng, lat]
    };
    Drawn { road: road(from, to).unwrap_or(Road { seconds: 0, meters: 0 }), line: vec![position(from), position(to)] }
}

fn placed(body: &str) -> Result<(u16, String), Problem> {
    let request = InsertionRequest::read(body)?;
    let (technician_days, skipped_technician_days) = places(&request, false).map_err(refused)?;
    Ok(found(&Insertions { routing_identity: MAP.into(), technician_days, skipped_technician_days }))
}

fn places(request: &InsertionRequest, stop: bool) -> Result<(Vec<InsertionDay>, Vec<SkippedTechnicianDay>), Failed> {
    let mut points = points(&request.snapshot);
    points.extend(request.job.location.unknown().and_then(|address| Some((address.clone(), locate(address)?))));
    insertions(request, &points, road, &AtomicBool::new(stop))
}

/// The answer without what each scheduler says in its own way: what a day costs that does not hold, the order in which
/// routes are drawn and in which a message names places, and which visit it names when several start during time off.
fn told(call: &str, answer: &str) -> Value {
    let mut answer: Value = serde_json::from_str(answer).expect("JSON");
    if call == "evaluate" && answer["feasible"] == false {
        answer["costCents"].take();
        answer["overtimeMinutes"].take();
    }
    if let Some(routes) = answer.get_mut("routes").and_then(Value::as_array_mut).filter(|_| call == "geometry") {
        routes.sort_by_key(|route| route["technicianId"].to_string());
    }
    for day in answer.get_mut("skippedTechnicianDays").and_then(Value::as_array_mut).into_iter().flatten() {
        let message = day["message"].as_str().expect("a text").replace("to draw", "to include");
        let mut words: Vec<&str> = message.split([' ', ',', ';']).collect();
        words.sort_unstable();
        day["message"] = words.into();
    }
    if let Some(message) = answer.get_mut("message") {
        let overlap = " starts during an absence of ";
        let told = message.as_str().expect("a text");
        *message = if told.contains(overlap) { overlap.into() } else { told.into() };
    }
    answer
}

#[test]
fn answers_every_request_as_java_does() {
    let text = lines("routes.jsonl");
    let (mut asked, mut wrong, mut answers) = (0, Vec::new(), BTreeMap::new());
    for case in text.lines() {
        let case: Case = serde_json::from_str(case).expect("a fixture");
        let (status, text) = answer(&case);
        let same = if status == 400 {
            rightly_refused(case.status, &text)
        } else {
            let told = |answer| told(&case.call, answer);
            status == case.status && (text == case.answer || told(&text) == told(&case.answer))
        };
        asked += 1;
        *answers.entry((case.call.clone(), status)).or_insert(0) += 1;
        if !same {
            let Case { name, call, body, status: java, answer } = case;
            wrong.push(format!("{name} {call} {body}\n java {java} {answer}\n rust {status} {text}"));
        }
    }
    assert!(wrong.is_empty(), "{} of {asked} answers differ:\n{}", wrong.len(), wrong.join("\n"));
    for call in ["evaluate", "geometry", "insertions"] {
        for status in [200, 400, 422] {
            // Only what a request says can keep routes from being evaluated.
            let told = answers.contains_key(&(call.to_owned(), status));
            assert_eq!(told, (call, status) != ("evaluate", 422), "{call} {status} in {answers:?}");
        }
    }
}

#[test]
fn looks_no_further_once_nobody_waits_for_the_places() {
    let text = lines("routes.jsonl");
    let mut cases = text.lines().map(|case| serde_json::from_str::<Case>(case).expect("a fixture"));
    let case = cases.find(|case| case.call == "insertions" && case.status == 200).expect("a request with an answer");
    let request = InsertionRequest::read(&case.body).expect("a request");
    let days = |stop| places(&request, stop).expect("places").0.len();
    assert_eq!((days(false) > 0, days(true)), (true, 0));
}
