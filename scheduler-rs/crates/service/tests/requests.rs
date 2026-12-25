//! What the comparison with Java's answers does not show: the words of a refusal, the requests that Java cannot answer, and
//! what those requests happen not to have.

mod faults;

use engine::daily::Effort;
use engine::day::Span;
use engine::search::Limits;
use faults::refuses;
use serde_json::Value;
use service::answer::{Decision, Document, ErrorCode, Problem, Proposal, SkippedTechnicianDay};
use service::calculate::{calculate, effort, frozen};
use service::commit::{CommitReceipt, CommitRequest};
use service::draft::{Draft, Point, Road};
use service::evaluate::{Evaluation, EvaluationRequest, evaluate};
use service::facts::{Appointment, Job, Snapshot, TechnicianDay};
use service::insert::{Gap, InsertionDay, InsertionRequest, insertions};
use service::json::{self, Invalid, MAX_BYTES};
use service::request::{Operation, Request};
use service::time::Instant;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

const REQUEST: &str = r#"{"requestId":"5f0f2a1e-3c1f-4b57-9d0a-0d9d1f1c2b3a","serviceDate":"2026-10-12","snapshot":{
"metroId":"omaha","timeZone":"America/Chicago",
"rates":{"regularHourly":"20","overtimeHourly":"30","mileagePerMile":"0.67","travelBufferPct":"0.2","travelBufferMinutes":2,
"arrivalBuffer":{"percent":25,"minMinutes":15,"maxMinutes":60}},
"policy":{"fairnessBudget":"0.02","dailySearch":"TABU_KOPT","costSearchSeconds":10,"fairnessSearchSeconds":5,
"bookingDeadlineMs":5000,"regularWindowThreshold":2,"unimprovedSearchSeconds":3},
"technicians":[{"id":"tech-1","qualifications":["install","repair"]}],
"technicianDays":[{"technicianId":"tech-1","serviceDate":"2026-10-12","lastModified":"2026-10-10T15:04:05.123Z",
"shift":{"start":"2026-10-12T08:00:00-05:00","end":"2026-10-12T17:00:00-05:00"},
"absences":[{"start":"2026-10-12T15:00:00-05:00","end":"2026-10-12T16:00:00-05:00"}],
"start":{"lat":41.25,"lng":-96.01},"end":{"address":{"line1":"1 Elm St","city":"Omaha","state":"NE","postalCode":"68102"}},
"maxPaidMinutes":540,"lunch":{"earliestStart":"2026-10-12T11:00:00-05:00","latestEnd":"2026-10-12T13:00:00-05:00",
"durationMinutes":60,"order":"LUNCH_THEN_DRIVE"}}],
"appointments":[{"id":"appt-1","technicianId":"tech-1","serviceDate":"2026-10-12","serviceId":"install",
"durationMinutes":45,"window":{"start":"2026-10-12T09:00:00-05:00","end":"2026-10-12T11:00:00-05:00"},
"location":{"lat":41.3,"lng":-96.1},"sequence":0,"plannedStart":"2026-10-12T09:15:00-05:00"}]}}"#;

const PROPOSAL: &str = r#"{"proposalId":"prop-1","inputRevision":"00000000000000000000000000000000000000000000000000000000000000ff",
"decision":"IMPROVED","reason":"COST_REDUCTION: lower fleet cost within policy","routes":[{"technicianId":"tech-1",
"serviceDate":"2026-10-12","stops":[{"appointmentId":"appt-1","sequence":0,"plannedStart":"2026-10-12T14:15:00Z",
"plannedEnd":"2026-10-12T15:00:00Z"}],"lunch":{"start":"2026-10-12T17:00:00Z","end":"2026-10-12T18:00:00Z"},
"paidMinutes":108,"regularMinutes":420}],"unresolvedAppointmentIds":[],"skippedTechnicianDays":[{"technicianId":"tech-2","serviceDate":"2026-10-12",
"reason":"LOCATION_UNRESOLVED","message":"No coordinates"}],"costCents":5000,"overtimeMinutes":0,"costLowerBoundCents":4900}"#;

#[test]
fn names_what_is_wrong_with_a_request() {
    let day = "$.snapshot.technicianDays[0]";
    refuses(
        REQUEST,
        |body| Request::read(Operation::DailyProposal, body),
        &[
            // The text.
            (
                "}]}}",
                "}]}",
                "Malformed JSON: expected a comma or the end of the object and found the end at line 16, column 95",
            ),
            ("}]}}", "}]}} {}", "Unexpected content after the JSON value at line 16, column 97"),
            (
                "\"metroId\"",
                "\"timeZone\":\"UTC\",\"metroId\"",
                "Duplicate field 'timeZone' in the object that ends at line 16, column 95",
            ),
            // The shape.
            ("\"serviceDate\":\"2026-10-12\",", "", "Missing serviceDate"),
            ("\"snapshot\"", "\"facts\"", "Unknown field \"facts\""),
            ("\"sequence\":0", "\"sequence\":0,\"note\":null", "Unknown field \"note\" at $.snapshot.appointments[0]"),
            ("\"sequence\":0", "\"sequence\":null", "Missing appointment.sequence at $.snapshot.appointments[0]"),
            (
                "\"install\",\"repair\"",
                "\"install\",null",
                "Missing technician.qualifications item at $.snapshot.technicians[0].qualifications",
            ),
            (
                "[\"install\",\"repair\"]",
                "\"install\"",
                "Expected an array at $.snapshot.technicians[0].qualifications",
            ),
            (
                "{\"lat\":41.25,\"lng\":-96.01}",
                "[41.25,-96.01]",
                "Expected an object at $.snapshot.technicianDays[0].start",
            ),
            // The types.
            ("\"metroId\":\"omaha\"", "\"metroId\":7", "Expected a string at $.snapshot.metroId"),
            ("45,", "45.0,", "Expected a whole number at $.snapshot.appointments[0].durationMinutes"),
            ("41.3,", "\"41.3\",", "Expected a number at $.snapshot.appointments[0].location.lat"),
            ("\"0.67\"", "0.67", "Expected a canonical decimal string at $.snapshot.rates.mileagePerMile"),
            ("\"0.67\"", "\"0.670\"", "Expected a canonical decimal string at $.snapshot.rates.mileagePerMile"),
            ("\"2026-10-12\"", "\"10/12/2026\"", "Expected a date (YYYY-MM-DD) at $.serviceDate"),
            (
                "2026-10-12T09:15:00-05:00",
                "2026-10-12T09:15:00",
                "Expected an RFC 3339 instant with an offset at $.snapshot.appointments[0].plannedStart",
            ),
            (
                "\"TABU_KOPT\"",
                "\"FAST\"",
                "Expected one of TABU, TABU_KOPT, TABU_KOPT_SIZE_3 at $.snapshot.policy.dailySearch",
            ),
            // The values.
            ("5f0f2a1e", "5F0F2A1E", "requestId must be a lowercase canonical UUID"),
            ("America/Chicago", "America/Omaha", "Unknown timeZone at $.snapshot"),
            ("\"id\":\"tech-1\"", "\"id\":\" tech-1\"", "Invalid technician.id at $.snapshot.technicians[0]"),
            (
                "\"install\",\"repair\"",
                "\"install\",\"install\"",
                "Duplicate technician.qualifications item at $.snapshot.technicians[0]",
            ),
            (
                "\"regularHourly\":\"20\"",
                "\"regularHourly\":\"-20\"",
                "regularHourly must not be negative at $.snapshot.rates",
            ),
            (
                "\"0.67\"",
                "\"0.67125\"",
                "mileagePerMile must have at most 4 decimal places and be at most 25 at $.snapshot.rates",
            ),
            (
                "\"minMinutes\":15",
                "\"minMinutes\":61",
                "rates.arrivalBuffer.minMinutes must be at most rates.arrivalBuffer.maxMinutes at $.snapshot.rates.arrivalBuffer",
            ),
            ("\"0.02\"", "\"1.01\"", "policy.fairnessBudget must be at most 1 at $.snapshot.policy"),
            (
                "\"fairnessSearchSeconds\":5",
                "\"fairnessSearchSeconds\":231",
                "policy.costSearchSeconds and policy.fairnessSearchSeconds together must be at most 240 at $.snapshot.policy",
            ),
            (
                "\"unimprovedSearchSeconds\":3",
                "\"unimprovedSearchSeconds\":11",
                "policy.unimprovedSearchSeconds must be between 1 and 10 at $.snapshot.policy",
            ),
            (
                "T17:00:00-05:00",
                "T08:00:00-05:00",
                "window.start must be before window.end at $.snapshot.technicianDays[0].shift",
            ),
            ("\"lat\":41.25,", "", "lat and lng must be given together at $.snapshot.technicianDays[0].start"),
            (
                "\"lat\":41.25,\"lng\":-96.01",
                "",
                "Location needs coordinates or an address at $.snapshot.technicianDays[0].start",
            ),
            ("41.25", "91", "Invalid lat at $.snapshot.technicianDays[0].start"),
            ("\"1 Elm St\"", "\" \"", "Blank address.line1 at $.snapshot.technicianDays[0].end.address"),
            ("\"NE\"", "\"Nebraska\"", "address.state must be two letters at $.snapshot.technicianDays[0].end.address"),
            ("\"68102\"", "\"6810\"", "address.postalCode is too short at $.snapshot.technicianDays[0].end.address"),
            (
                "T11:00:00-05:00\",\"latestEnd",
                "T07:00:00-05:00\",\"latestEnd",
                &format!("technicianDay.lunch must lie inside technicianDay.shift at {day}"),
            ),
            (
                "T15:00:00-05:00",
                "T12:30:00-05:00",
                &format!("technicianDay.lunch must not overlap technicianDay.absences at {day}"),
            ),
            (
                "\"durationMinutes\":60",
                "\"durationMinutes\":121",
                &format!(
                    "technicianDay.lunch.durationMinutes must fit between earliestStart and latestEnd at {day}.lunch"
                ),
            ),
            // What does not go together.
            ("\"id\":\"tech-1\"", "\"id\":\"tech-2\"", "Technician-day for unknown technician tech-1 at $.snapshot"),
            (
                "\"technicianId\":\"tech-1\",\"serviceDate\":\"2026-10-12\",\"serviceId\"",
                "\"technicianId\":\"tech-1\",\"serviceDate\":\"2026-10-13\",\"serviceId\"",
                "Appointment appt-1 has no technician-day at $.snapshot",
            ),
            ("\"2026-10-12\"", "\"2026-10-13\"", "Technician-day tech-1 on 2026-10-12 is outside serviceDate"),
        ],
    );
}

#[test]
fn names_what_is_wrong_with_a_repair() {
    let absence = r#""absence":{"technicianId":"tech-1","serviceDate":"2026-10-12","window":{"start":"2026-10-12T13:00:00Z","end":"2026-10-12T15:00:00Z"}}"#;
    let repair = REQUEST.replacen("\"serviceDate\":\"2026-10-12\"", absence, 1);
    refuses(
        &repair,
        |body| Request::read(Operation::RepairProposal, body),
        &[
            (absence, "\"absence\":null", "Missing absence"),
            (
                "\"technicianId\":\"tech-1\"",
                "\"technicianId\":\"tech-2\"",
                "Absent technician-day is not in the snapshot",
            ),
            ("T15:00:00Z", "T12:00:00Z", "window.start must be before window.end at $.absence.window"),
        ],
    );
}

#[test]
fn names_what_is_wrong_with_a_stored_proposal() {
    refuses(
        PROPOSAL,
        |text| json::read(text, Proposal::read),
        &[
            ("00ff", "00FF", "inputRevision must be a SHA-256 hex digest"),
            ("\"tech-2\"", "\"tech-1\"", "Technician tech-1 is routed or skipped twice"),
            ("4900", "5001", "costLowerBoundCents must be between 0 and 5000"),
            ("\"overtimeMinutes\":0", "\"overtimeMinutes\":1", "overtimeMinutes must be between 0 and 0"),
            ("T15:00:00Z", "T14:15:00Z", "plannedStart must be before plannedEnd at $.routes[0].stops[0]"),
            ("T18:00:00Z", "T17:00:00Z", "lunch.start must be before lunch.end at $.routes[0].lunch"),
            ("108", "421", "paidMinutes must be between 0 and 420 at $.routes[0]"),
            (",\"regularMinutes\":420", "", "paidMinutes and regularMinutes come together at $.routes[0]"),
            ("\"paidMinutes\":108,", "", "paidMinutes and regularMinutes come together at $.routes[0]"),
        ],
    );
}

#[test]
fn a_proposal_from_before_the_minutes_is_given_again_without_them() {
    let before = PROPOSAL.replace(",\n\"paidMinutes\":108,\"regularMinutes\":420", "").replace('\n', "");
    let read = json::read(&before, Proposal::read).expect("an older answer");
    assert_eq!(read.routes[0].load, None);
    assert_eq!(json::write(&read), before);
    let now = json::read(PROPOSAL, Proposal::read).expect("a sound answer");
    assert_eq!(json::write(&now), PROPOSAL.replace('\n', ""));
}

/// The facts of the sound request.
fn snapshot() -> &'static str {
    let (_, snapshot) = REQUEST.split_once("\"snapshot\":").expect("the facts");
    snapshot.strip_suffix('}').expect("an object")
}

/// A request for the places that a job could have among these facts.
fn insertion() -> String {
    let job =
        r#"{"id":"job","serviceId":"install","durationMinutes":720,"location":{"lat":41.3,"lng":-96.1},"window":null}"#;
    let snapshot = snapshot();
    format!(r#"{{"job":{job},"windowMinutes":120,"startStepMinutes":15,"routes":false,"snapshot":{snapshot}}}"#)
}

#[test]
fn names_what_is_wrong_with_an_evaluation() {
    let snapshot = snapshot();
    refuses(
        &format!(r#"{{"serviceDate":"2026-10-12","snapshot":{snapshot},"keepPlannedStarts":true}}"#),
        EvaluationRequest::read,
        &[
            ("true}", "\"true\"}", "Expected true or false at $.keepPlannedStarts"),
            ("true}", "1}", "Expected true or false at $.keepPlannedStarts"),
            ("{\"serviceDate\"", "{\"requestId\":\"x\",\"serviceDate\"", "Unknown field \"requestId\""),
            ("2026-10-12", "2026-10-13", "Technician-day tech-1 on 2026-10-12 is outside serviceDate"),
        ],
    );
}

#[test]
fn names_what_is_wrong_with_an_insertion() {
    refuses(
        &insertion(),
        InsertionRequest::read,
        &[
            ("\"id\":\"job\",", "", "Missing job.id at $.job"),
            (":720,", ":721,", "job.durationMinutes must be between 1 and 720 at $.job"),
            (":null}", ":{\"start\":\"2026-10-12T09:00:00Z\"}}", "Missing window.end at $.job.window"),
            (":120,", ":0,", "windowMinutes must be between 60 and 480"),
            (":120,", ":540,", "windowMinutes must be between 60 and 480"),
            (":120,", ":90,", "windowMinutes must be whole hours"),
            (":15,", ":20,", "startStepMinutes must be 15, 30 or 60"),
            ("\"routes\":false,", "", "Missing routes"),
            (":false", ":null", "Missing routes"),
            ("\"id\":\"job\"", "\"id\":\"tech-1\"", "job.id tech-1 is also a technician ID"),
            ("\"id\":\"job\"", "\"id\":\"appt-1\"", "job.id appt-1 is already an appointment in the snapshot"),
        ],
    );
    let mut request: Value = serde_json::from_str(&insertion()).expect("JSON");
    for list in ["technicians", "technicianDays"] {
        let facts = request["snapshot"][list].as_array_mut().expect("a list");
        let name = if list == "technicians" { "id" } else { "technicianId" };
        for other in 2..=201 {
            let mut another = facts[0].clone();
            another[name] = format!("tech-{other}").into();
            facts.push(another);
        }
    }
    let refused = |request: &Value| InsertionRequest::read(&request.to_string()).err().map(|Invalid(what)| what);
    assert_eq!(refused(&request).as_deref(), Some("A route insertion covers at most 200 technician-days"));
    request["snapshot"]["technicianDays"].as_array_mut().expect("a list").pop();
    assert_eq!(refused(&request), None);
}

#[test]
fn names_what_is_wrong_with_a_commit() {
    let day = r#"{"technicianId":"tech-1","serviceDate":"2026-10-12","lastModified":"2026-10-11T21:04:17.123456Z"}"#;
    let commit = format!(r#"{{"requestId":"0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d","technicianDays":[{day}]}}"#);
    let twice = format!("{day},{}", day.replace("21:04:17", "09:00:00"));
    refuses(
        &commit,
        CommitRequest::read,
        &[
            ("0a1b2c3d", "0A1B2C3D", "requestId must be a lowercase canonical UUID"),
            (day, "", "technicianDays must not be empty"),
            (day, &twice, "Duplicate technician-day tech-1 on 2026-10-12"),
            ("tech-1", " tech-1", "Invalid technicianDay.technicianId at $.technicianDays[0]"),
            (",\"lastModified\"", ",\"modified\"", "Unknown field \"modified\" at $.technicianDays[0]"),
            ("{\"requestId\"", "{\"tenantId\":\"x\",\"requestId\"", "Unknown field \"tenantId\""),
        ],
    );
}

#[test]
fn names_what_is_wrong_with_a_stored_receipt() {
    let receipt = r#"{"receiptId":"rcpt-1","assignments":[{"appointmentId":"appt-1","technicianId":"tech-1",
        "serviceDate":"2026-10-12","sequence":0,"plannedStart":"2026-10-12T14:15:00Z","plannedEnd":"2026-10-12T15:00:00Z"}],
        "technicianDays":[{"technicianId":"tech-1","serviceDate":"2026-10-12","lastModified":"2026-10-11T21:04:17Z"}]}"#;
    refuses(
        receipt,
        |text| json::read(text, CommitReceipt::read),
        &[
            ("\"rcpt-1\"", "\"\"", "Invalid receiptId"),
            (":0,", ":-1,", "sequence must be between 0 and 2147483647 at $.assignments[0]"),
            ("T15:00:00Z", "T14:15:00Z", "plannedStart must be before plannedEnd at $.assignments[0]"),
        ],
    );
    let stale = r#"{"error":"STALE","message":"Technician-day changed since the proposal was computed","retryable":false,
        "changed":[{"technicianId":"tech-1","serviceDate":"2026-10-12","lastModified":"2026-10-11T21:04:17Z"}]}"#;
    refuses(
        stale,
        |text| json::read(text, Problem::read),
        &[
            ("STALE", "NOT_COMMITTABLE", "changed goes with STALE"),
            (
                "{\"technicianId\":\"tech-1\",\"serviceDate\":\"2026-10-12\",\"lastModified\":\"2026-10-11T21:04:17Z\"}",
                "",
                "changed goes with STALE",
            ),
        ],
    );
}

#[test]
fn refuses_documents_that_are_too_large() {
    let read = |text: &str| Request::read(Operation::DailyProposal, text).expect_err("a refusal").0;
    assert_eq!(read(&" ".repeat(MAX_BYTES + 1)), "The document exceeds 8 MiB");
    assert_eq!(read(&"[".repeat(100_000)), "Values lie more than 64 deep in each other at line 1, column 65");
    // Names are looked for twice in an object however many it has, without comparing each with all others.
    let fields: Vec<String> = (0..500_000).map(|field| format!("\"{field}\":1")).collect();
    let object = |last: &str| read(&format!("{{{},\"{last}\":1}}", fields.join(",")));
    assert_eq!(object("500000"), "Unknown field \"0\"");
    assert_eq!(object("499999"), "Duplicate field '499999' in the object that ends at line 1, column 5388903");
}

/// The sound request with these texts in the place of others.
fn request(changes: &[(&str, &str)]) -> Request {
    let body = changes.iter().fold(REQUEST.to_owned(), |body, (old, new)| {
        assert!(body.contains(old), "{old} is not in the request");
        body.replace(old, new)
    });
    Request::read(Operation::DailyProposal, &body).expect("a sound request")
}

/// Every drive takes ten minutes, for which the client plans fourteen.
fn road(_: Point, _: Point) -> Option<Road> {
    Some(Road { seconds: 600, meters: 8000 })
}

/// The answer to a request on these roads when no address is known.
fn answer(request: &Request) -> Proposal {
    let draft = Draft::new(&request.snapshot, request.date(), &HashMap::new());
    let day = draft.day(road);
    let effort = Effort { cost: Limits { iterations: Some(20), ..Limits::default() }, ..Effort::default() };
    calculate(request, &draft, &day, "prop-1".into(), &effort, &AtomicBool::new(false)).expect("a proposal")
}

/// The end of the technician's day at coordinates instead of an address.
const HOME: (&str, &str) = (
    r#""address":{"line1":"1 Elm St","city":"Omaha","state":"NE","postalCode":"68102"}"#,
    r#""lat":41.25,"lng":-96.01"#,
);

#[test]
fn answers_a_request_without_technician_days() {
    let days = REQUEST.split_once("\"technicianDays\":").expect("the days").1;
    let answer = answer(&request(&[(days, "[],\"appointments\":[]}}")]));
    assert_eq!((answer.decision, answer.reason.as_str()), (Decision::NoImprovement, "No appointments to optimize"));
    assert_eq!((answer.routes, answer.skipped_technician_days, answer.cost_cents), (vec![], vec![], 0));
}

#[test]
fn leaves_a_technician_whose_places_are_not_known() {
    let answer = answer(&request(&[]));
    assert_eq!((answer.decision, answer.reason.as_str()), (Decision::NoImprovement, "No appointments to optimize"));
    let [skipped] = &answer.skipped_technician_days[..] else { panic!("one technician-day is left out") };
    let what =
        "No coordinates and no certain address match for end location; send coordinates to include this technician-day";
    assert_eq!((skipped.technician_id.as_str(), skipped.message.as_str()), ("tech-1", what));
}

#[test]
fn plans_an_appointment_with_the_id_of_its_technician() {
    let answer = answer(&request(&[HOME, ("appt-1", "tech-1")]));
    let [route] = &answer.routes[..] else { panic!("one route") };
    assert_eq!((route.technician_id.as_str(), route.stops[0].appointment_id.as_str()), ("tech-1", "tech-1"));
    // Nine and eleven o'clock: of all days that cost the same the earliest counts, and then the earliest lunch.
    assert_eq!(route.stops[0].planned_start.to_string(), "2026-10-12T14:00:00Z");
    assert_eq!(route.lunch.expect("a lunch").start.to_string(), "2026-10-12T16:00:00Z");
}

#[test]
fn tightens_fractions_of_a_second() {
    let request = request(&[
        HOME,
        ("T08:00:00-", "T08:00:00.5-"),
        ("T17:00:00-", "T17:00:00.5-"),
        ("T15:00:00-", "T15:00:00.5-"),
        ("T16:00:00-", "T16:00:00.5-"),
        ("T09:00:00-", "T09:00:00.5-"),
        ("T11:00:00-", "T11:00:00.5-"),
        ("T13:00:00-", "T13:00:00.5-"),
    ]);
    let draft = Draft::new(&request.snapshot, request.date(), &HashMap::new());
    let day = draft.day(|_, _| None);
    // Seconds after midnight in UTC, which is five hours ahead.
    let span = |start: i64, end: i64| Span { start: start + 5 * 3600, end: end + 5 * 3600 };
    let technician = &day.technicians[0];
    assert_eq!(technician.shift, span(8 * 3600 + 1, 17 * 3600));
    assert_eq!(technician.absences, [span(15 * 3600, 16 * 3600 + 1)]);
    assert_eq!(technician.lunch.as_ref().expect("a lunch").window, span(11 * 3600 + 1, 13 * 3600));
    // The window's end is the first moment that is too late, and 11:00:00 is before it.
    assert_eq!(day.visits[0].window, span(9 * 3600 + 1, 11 * 3600 + 1));
}

/// The routes of the sound request, timed as they are after a change to its visit, which may become several.
fn timed(keep_starts: bool, change: impl FnOnce(Appointment) -> Vec<Appointment>) -> Evaluation {
    let mut request = request(&[HOME]);
    request.snapshot.appointments = change(request.snapshot.appointments.remove(0));
    let request = EvaluationRequest { date: request.date(), snapshot: request.snapshot, keep_starts };
    evaluate(&request, &HashMap::new(), road).expect("an evaluation")
}

#[test]
fn keeps_a_start_to_the_fraction_of_a_second() {
    let start = Instant::parse("2026-10-12T14:15:00.25Z").expect("an instant");
    let evaluation = timed(true, |visit| vec![Appointment { planned_start: start, ..visit }]);
    let stop = &evaluation.routes[0].stops[0];
    assert_eq!((stop.planned_start, stop.planned_end), (start, start.minutes_after(45)));
}

#[test]
fn tells_no_more_overtime_than_the_contract_has_a_number_for() {
    let overtime = |visits| {
        let visit = |visit: &Appointment, sequence| Appointment {
            id: format!("appt-{sequence}"),
            sequence,
            duration_minutes: 720,
            ..visit.clone()
        };
        let evaluation = timed(false, |first| (0..visits).map(|sequence| visit(&first, sequence)).collect());
        assert!(!evaluation.feasible && evaluation.routes.is_empty());
        evaluation.overtime_minutes
    };
    // Twelve hours from nine o'clock and the way home, when the shift ends at five.
    assert_eq!(overtime(1), (9 + 12 - 17) * 60 + 14);
    assert_eq!(overtime(3), 1440);
}

/// The places among these facts for a job of 46 minutes, with a start on every full hour.
fn places(snapshot: Snapshot) -> (Vec<InsertionDay>, Vec<SkippedTechnicianDay>) {
    let job = Job {
        id: "job".into(),
        service_id: "install".into(),
        duration_minutes: 46,
        location: snapshot.appointments[0].location.clone(),
    };
    let request =
        InsertionRequest { snapshot, job, promised: None, window_minutes: 120, step_minutes: 60, routes: false };
    insertions(&request, &HashMap::new(), road, &AtomicBool::new(false)).expect("places")
}

#[test]
fn offers_a_start_until_the_shift_is_just_long_enough() {
    let mut snapshot = request(&[HOME]).snapshot;
    snapshot.technician_days[0].absences.clear();
    let (days, _) = places(snapshot);
    let starts = |gap: &Gap| gap.starts.iter().map(|start| start.planned_start.to_string()).collect::<Vec<_>>();
    let [before, after] = &days[0].gaps[..] else { panic!("two gaps") };
    // Any later and the visit that follows would begin after eleven o'clock.
    assert_eq!(starts(before), ["2026-10-12T14:00:00Z"]);
    // At noon the lunch has no place. The last start brings the technician home at five o'clock.
    let hours = [15, 16, 18, 19, 20, 21];
    assert_eq!(starts(after), hours.map(|hour| format!("2026-10-12T{hour}:00:00Z")));
}

#[test]
fn names_what_is_left_out_in_order() {
    let mut snapshot = request(&[]).snapshot;
    let day = snapshot.technician_days[0].clone();
    let another = |id: &str| TechnicianDay { technician_id: id.into(), ..day.clone() };
    snapshot.technician_days.splice(0..0, ["tech-2", "tech-3"].map(another));
    let (days, skipped) = places(snapshot.clone());
    let who: Vec<_> = skipped.iter().map(|day| day.technician_id.as_str()).collect();
    assert_eq!((days.len(), who), (0, vec!["tech-1", "tech-2", "tech-3"]));

    // The visits of a day are named as they were sent, whatever their order in the route.
    let visit = snapshot.appointments.remove(0);
    let location = snapshot.technician_days[0].end.clone();
    for (id, sequence) in [("last", 2), ("first", 0), ("next", 1)] {
        snapshot.appointments.push(Appointment {
            id: id.into(),
            sequence,
            location: location.clone(),
            ..visit.clone()
        });
    }
    let draft = Draft::new(&snapshot, visit.service_date, &HashMap::new());
    let what = "end location, appointment last, appointment first, appointment next";
    assert!(draft.skipped()[2].message.contains(what), "{:?}", draft.skipped());
}

#[test]
fn freezes_routes_at_six_in_the_morning() {
    let request = request(&[]);
    let zone = &request.snapshot.time_zone;
    let at = |now| frozen(request.date(), zone, Instant::parse(now).expect("an instant"));
    assert_eq!(at("2026-10-12T10:59:59.999Z"), None);
    let words = "Routes for 2026-10-12 are frozen from 6 a.m. local time";
    assert_eq!(at("2026-10-12T11:00:00Z"), Some(Problem::new(ErrorCode::IncompleteFacts, words)));
}

#[test]
fn searches_as_long_as_the_client_asked() {
    let seconds = |seconds| Some(Duration::from_secs(seconds));
    let found = effort(&request(&[]).snapshot.policy, 4);
    let limits = |time| Limits { time: seconds(time), unimproved: seconds(3), threads: 4, ..Limits::default() };
    assert_eq!((found.cost, found.fairness), (limits(10), Some(limits(5))));
    let changes =
        [("\"fairnessSearchSeconds\":5", "\"fairnessSearchSeconds\":0"), (",\"unimprovedSearchSeconds\":3", "")];
    let found = effort(&request(&changes).snapshot.policy, 1);
    assert_eq!((found.cost, found.fairness), (Limits { time: seconds(10), threads: 1, ..Limits::default() }, None));
}

#[test]
fn keeps_the_problems_that_would_come_back_every_time() {
    let kept = |code: &&str| ErrorCode::named(code).expect("a code").settles();
    let codes = [
        "INVALID_REQUEST",
        "NOT_FOUND",
        "STALE",
        "NOT_COMMITTABLE",
        "HOLD_UNAVAILABLE",
        "INCOMPLETE_FACTS",
        "CURRENT_ROUTES_INFEASIBLE",
    ];
    assert!(codes.iter().all(kept));
    let codes = [
        "BUSY",
        "ROUTING_UNAVAILABLE",
        "CALCULATION_UNAVAILABLE",
        "SERVICE_UNAVAILABLE",
        "CANCELLED",
        "INTERNAL_ERROR",
    ];
    assert!(!codes.iter().any(kept));
}
