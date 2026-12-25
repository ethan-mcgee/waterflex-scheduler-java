//! What Java's answers do not show: the words of a refusal, and the requests that Java cannot answer.

use engine::daily::Effort;
use engine::day::Span;
use engine::search::Limits;
use service::answer::{Decision, ErrorCode, Problem, Proposal};
use service::calculate::{calculate, effort, frozen};
use service::draft::{Draft, Road};
use service::json::{self, Invalid, MAX_BYTES};
use service::request::{Operation, Request};
use service::time::Instant;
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
"plannedEnd":"2026-10-12T15:00:00Z"}],"lunch":{"start":"2026-10-12T17:00:00Z","end":"2026-10-12T18:00:00Z"}}],
"unresolvedAppointmentIds":[],"skippedTechnicianDays":[{"technicianId":"tech-2","serviceDate":"2026-10-12",
"reason":"LOCATION_UNRESOLVED","message":"No coordinates"}],"costCents":5000,"overtimeMinutes":0,"costLowerBoundCents":4900}"#;

/// Puts one text for another in a document that is sound, and compares what the reader then says.
fn refuses<T>(sound: &str, read: impl Fn(&str) -> Result<T, Invalid>, faults: &[(&str, &str, &str)]) {
    assert_eq!(read(sound).err(), None);
    let mut wrong = Vec::new();
    for (old, new, what) in faults {
        assert!(sound.contains(old), "{old} is not in the document");
        let said = read(&sound.replacen(old, new, 1)).err().map(|Invalid(message)| message);
        if said.as_deref() != Some(what) {
            wrong.push(format!("{new} for {old}: {said:?}, not {what:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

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
            ("\"metroId\"", "\"timeZone\":\"UTC\",\"metroId\"", "Duplicate field 'timeZone' at line 2, column 46"),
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
        ],
    );
}

#[test]
fn refuses_documents_that_are_too_large() {
    let read = |text: &str| Request::read(Operation::DailyProposal, text).expect_err("a refusal").0;
    assert_eq!(read(&" ".repeat(MAX_BYTES + 1)), "The document exceeds 8 MiB");
    assert_eq!(read(&"[".repeat(100_000)), "Values lie more than 64 deep in each other at line 1, column 65");
    // Every field is compared with the others, so there must not be many.
    let fields: Vec<String> = (0..500_000).map(|field| format!("\"{field}\":1")).collect();
    assert_eq!(read(&format!("{{{}}}", fields.join(","))), "An object has more than 64 fields at line 1, column 440");
}

/// The sound request with these texts in the place of others.
fn request(changes: &[(&str, &str)]) -> Request {
    let body = changes.iter().fold(REQUEST.to_owned(), |body, (old, new)| {
        assert!(body.contains(old), "{old} is not in the request");
        body.replace(old, new)
    });
    Request::read(Operation::DailyProposal, &body).expect("a sound request")
}

/// The answer to a request when every drive takes ten minutes and no address is known.
fn answer(request: &Request) -> Proposal {
    let draft = Draft::new(request, |_| None);
    let day = draft.day(|_, _| Some(Road { seconds: 600, meters: 8000 }));
    let effort = Effort { cost: Limits { iterations: Some(20), ..Limits::default() }, ..Effort::default() };
    calculate(&draft, &day, "prop-1".into(), &effort, &AtomicBool::new(false)).expect("a proposal")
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
    let draft = Draft::new(&request, |_| None);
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

#[test]
fn freezes_routes_at_six_in_the_morning() {
    let request = request(&[]);
    let at = |now| frozen(&request, Instant::parse(now).expect("an instant"));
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
