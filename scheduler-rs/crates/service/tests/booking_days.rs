//! What the comparison with Java's days does not show: the words of a refusal, and one by one the rules by which a held slot
//! stands or is lost.

mod faults;

use faults::refuses;
use serde_json::Value;
use service::answer::Document;
use service::booking::offers::{Horizon, OfferSet, OffersRequest};
use service::booking::reconcile::{Ending, HostDay, HostRoute};
use service::booking::state::{DayState, Version};
use service::json;
use service::time::{Date, Instant};
use std::collections::{BTreeMap, HashMap};

const REQUEST: &str = r#"{"requestId":"5f0f2a1e-3c1f-4b57-9d0a-0d9d1f1c2b3a",
"job":{"id":"job","serviceId":"install","durationMinutes":60,"location":{"lat":41.3,"lng":-96.1}},
"horizon":{"firstDate":"2026-10-12","lastDate":"2026-10-14"},"offerLimit":4,"windowHours":2,
"snapshot":{"metroId":"omaha","timeZone":"America/Chicago",
"rates":{"regularHourly":"20","overtimeHourly":"30","mileagePerMile":"0.67","travelBufferPct":"0.2","travelBufferMinutes":2},
"policy":{"fairnessBudget":"0.02","dailySearch":"TABU_KOPT","costSearchSeconds":10,"fairnessSearchSeconds":5,
"bookingDeadlineMs":5000,"regularWindowThreshold":2},
"technicians":[{"id":"tech-1","qualifications":["install"]}],
"technicianDays":[{"technicianId":"tech-1","serviceDate":"2026-10-12","lastModified":"2026-10-10T15:04:05.123Z",
"shift":{"start":"2026-10-12T08:00:00-05:00","end":"2026-10-12T17:00:00-05:00"},"absences":[],
"start":{"lat":41.25,"lng":-96.01},"end":{"lat":41.25,"lng":-96.01},"maxPaidMinutes":540}],
"appointments":[{"id":"appt-1","technicianId":"tech-1","serviceDate":"2026-10-12","serviceId":"install",
"durationMinutes":45,"window":{"start":"2026-10-12T09:00:00-05:00","end":"2026-10-12T11:00:00-05:00"},
"location":{"lat":41.3,"lng":-96.1},"sequence":4,"plannedStart":"2026-10-12T09:15:00-05:00"},
{"id":"appt-0","technicianId":"tech-1","serviceDate":"2026-10-12","serviceId":"install",
"durationMinutes":45,"window":{"start":"2026-10-12T09:00:00-05:00","end":"2026-10-12T11:00:00-05:00"},
"location":{"lat":41.3,"lng":-96.1},"sequence":2,"plannedStart":"2026-10-12T09:15:00-05:00"}]}}"#;

const OFFERS: &str = r#"{"offerSetId":"set-1","expiresAt":"2026-10-11T12:10:00Z","offers":[{"offerId":"offer-1",
"serviceDate":"2026-10-12","window":{"start":"2026-10-12T14:00:00Z","end":"2026-10-12T16:00:00Z"}}],
"searchComplete":false,"skippedTechnicianDays":[],"refinement":"SHORTENED","incompleteDates":["2026-10-12","2026-10-14"],
"refinementStop":"CAP","regularWindowsFound":7,"stageTimings":{"insertionMs":12,"refinementMs":340}}"#;

const DAY: &str = r#"{"holds":{"hold-1":{"jobId":"job-1","offerId":"offer-1","offerSetId":"set-1",
"expiresAt":"2026-10-11T12:10:00Z","serviceId":"install","windowStart":"2026-10-12T14:00:00Z",
"windowEnd":"2026-10-12T16:00:00Z","durationMinutes":60,"lat":41.3,"lng":-96.1,"plannedStart":"2026-10-12T14:20:00Z",
"technicianId":"tech-1","source":"HOST"}},"technicians":{
"tech-1":{"version":5,"expected":["appt-1"],"route":["appt-1","hold-1"],"superseded":[3,4],"unwritten":null},
"tech-2":{"version":0,"expected":["appt-2","appt-3"],"route":["appt-3","appt-2"],
"unwritten":{"before":["appt-3"],"until":"2026-10-11T12:05:00Z"}}}}"#;

#[test]
fn names_what_is_wrong_with_a_request_for_offers() {
    refuses(
        REQUEST,
        OffersRequest::read,
        &[
            ("5f0f2a1e", "5F0F2A1E", "requestId must be a lowercase canonical UUID"),
            ("\"id\":\"job\",", "\"id\":\"job\",\"window\":null,", "Unknown field \"window\" at $.job"),
            (":60,", ":0,", "job.durationMinutes must be between 1 and 720 at $.job"),
            ("\"id\":\"job\"", "\"id\":\"tech-1\"", "job.id tech-1 is also a technician ID"),
            ("\"id\":\"job\"", "\"id\":\"appt-1\"", "job.id appt-1 is already an appointment in the snapshot"),
            ("\"offerLimit\":4,", "", "Missing offerLimit"),
            ("\"offerLimit\":4", "\"offerLimit\":5", "offerLimit must be between 1 and 4"),
            ("\"windowHours\":2", "\"windowHours\":9", "windowHours must be between 1 and 8"),
            ("2026-10-14", "2026-10-11", "horizon.lastDate is before horizon.firstDate at $.horizon"),
            ("2026-10-14", "2026-11-02", "A horizon covers at most 21 dates at $.horizon"),
            ("2026-10-12", "2026-10-13", "Technician-day tech-1 on 2026-10-12 is outside the horizon"),
            (
                "2026-10-10T",
                "1969-10-10T",
                "Technician-day tech-1 on 2026-10-12 must have a lastModified from 1970 to 2262",
            ),
            (
                "2026-10-10T",
                "2262-10-10T",
                "Technician-day tech-1 on 2026-10-12 must have a lastModified from 1970 to 2262",
            ),
        ],
    );
    OffersRequest::read(&REQUEST.replace("2026-10-14", "2026-11-01")).expect("three weeks");
}

#[test]
fn has_the_facts_of_every_date() {
    let request = OffersRequest::read(REQUEST).expect("a request");
    let (place, days) = request.facts(&HashMap::new()).expect("facts");
    assert_eq!(place.to_string(), "41.30000,-96.10000");
    let days: Vec<(String, Vec<&str>)> =
        days.iter().map(|day| (day.date().to_string(), day.stops().iter().map(|stop| stop.id).collect())).collect();
    // Both appointments start at the same moment, so that their IDs decide.
    let monday = ("2026-10-12".to_owned(), vec!["appt-0", "appt-1"]);
    assert_eq!(days, [monday, ("2026-10-13".into(), vec![]), ("2026-10-14".into(), vec![])]);
    let refused = |old: &str, new: &str| {
        let request = OffersRequest::read(&REQUEST.replacen(old, new, 1)).expect("a request");
        request.facts(&HashMap::new()).expect_err("a problem").message
    };
    let disorder = "Technician-day tech-1 on 2026-10-12 has appointments whose sequence and plannedStart disagree";
    assert_eq!(refused("\"sequence\":4", "\"sequence\":1"), disorder);
    assert_eq!(refused("T09:15:00-05:00", "T09:14:59-05:00"), disorder);
    assert_eq!(
        refused(
            "{\"lat\":41.3,\"lng\":-96.1}",
            "{\"address\":{\"line1\":\"1 Elm\",\"city\":\"Omaha\",\"state\":\"NE\",\"postalCode\":\"68102\"}}"
        ),
        "No coordinates and no certain address match for the job location; send coordinates to book it"
    );
}

#[test]
fn the_order_of_a_day_says_nothing_about_the_next_one() {
    let mut request: Value = serde_json::from_str(REQUEST).expect("JSON");
    let facts = &mut request["snapshot"];
    let mut tomorrow = facts["technicianDays"][0].clone();
    tomorrow["serviceDate"] = "2026-10-13".into();
    facts["technicianDays"].as_array_mut().expect("a list").push(tomorrow);
    let visit = &mut facts["appointments"][0];
    visit["serviceDate"] = "2026-10-13".into();
    visit["plannedStart"] = "2026-10-12T06:00:00-05:00".into();
    let request = OffersRequest::read(&request.to_string()).expect("a request");
    let (_, days) = request.facts(&HashMap::new()).expect("facts");
    assert_eq!(days.iter().map(|day| day.stops().len()).collect::<Vec<_>>(), [1, 1, 0]);
}

#[test]
fn a_horizon_ends_with_the_calendar() {
    let date = |text| Date::parse(text).expect("a date");
    let horizon = Horizon { first_date: date("9999-12-30"), last_date: date("9999-12-31") };
    assert!(horizon.dates().eq([horizon.first_date, horizon.last_date]));
}

#[test]
fn names_what_is_wrong_with_stored_offers() {
    let offer =
        &OFFERS[OFFERS.find("{\"offerId\"").expect("an offer")..OFFERS.find("],").expect("the end of the offers")];
    let offers = |count: usize| {
        let offers: Vec<String> =
            (0..count).map(|number| offer.replace("offer-1", &format!("offer-{number}"))).collect();
        offers.join(",")
    };
    json::read(&OFFERS.replace(offer, &offers(4)), OfferSet::read).expect("four offers");
    refuses(
        OFFERS,
        |text| json::read(text, OfferSet::read),
        &[
            (offer, &offers(5), "At most 4 offers"),
            (offer, &format!("{offer},{offer}"), "Duplicate offer offer-1"),
            ("\"offer-1\"", "\"\"", "Invalid offerId at $.offers[0]"),
            ("\"2026-10-14\"", "\"2026-10-12\"", "incompleteDates must be ascending without repeats"),
            ("\"2026-10-14\"", "\"2026-10-11\"", "incompleteDates must be ascending without repeats"),
            ("false", "true", "A complete search has no incompleteDates"),
            ("SHORTENED", "COMPLETE", "refinementStop goes with SHORTENED"),
            ("\"refinement\":\"SHORTENED\",", "", "refinementStop goes with SHORTENED"),
            (":7,", ":-1,", "regularWindowsFound must be between 0 and 2147483647"),
            (":12,", ":-1,", "stageTimings.insertionMs must be between 0 and 9223372036854775807 at $.stageTimings"),
            (":340}", ":-1}", "stageTimings.refinementMs must be between 0 and 9223372036854775807 at $.stageTimings"),
        ],
    );
}

#[test]
fn names_what_is_wrong_with_a_stored_day() {
    let versions = |count: usize| (6..6 + count).map(|version| version.to_string()).collect::<Vec<_>>().join(",");
    json::read(&DAY.replace("3,4", &versions(32)), DayState::read).expect("32 versions");
    let superseded = "superseded must be at most 32 different earlier versions at $.technicians.tech-1";
    let hold = "at $.holds.hold-1";
    refuses(
        DAY,
        |text| json::read(text, DayState::read),
        &[
            ("\"tech-2\":{", "\" tech-2\":{", "Invalid name \" tech-2\" at $.technicians"),
            ("\"tech-2\":{", "\"tech-1\":{", "Duplicate field 'tech-1' in the object that ends at line 7, column 67"),
            (":5,", ":-5,", "A version must not be negative at $.technicians.tech-1.version"),
            (":5,", ":5.0,", "Expected a whole number at $.technicians.tech-1.version"),
            ("[3,4]", "[3,-4]", "A version must not be negative at $.technicians.tech-1.superseded[1]"),
            ("[3,4]", "[3,3]", superseded),
            ("[3,4]", "[3,5]", superseded),
            ("3,4", &versions(33), superseded),
            ("\"until\"", "\"since\"", "Unknown field \"since\" at $.technicians.tech-2.unwritten"),
            ("60,", "721,", &format!("hold.durationMinutes must be between 1 and 720 {hold}")),
            ("41.3", "90.5", &format!("Invalid hold.lat {hold}")),
            ("-96.1", "-180.5", &format!("Invalid hold.lng {hold}")),
            ("T16:00", "T14:00", &format!("hold.windowStart must be before hold.windowEnd {hold}")),
            ("\"HOST\"", "\"GUESS\"", &format!("Expected one of HOST, NOMINATIM {hold}.source")),
            // The routes together.
            ("[\"appt-2\",\"appt-3\"]", "[\"appt-1\",\"appt-3\"]", "Appointment appt-1 is expected twice"),
            ("[\"appt-3\",\"appt-2\"]", "[\"appt-3\",\"appt-1\"]", "Visit appt-1 is on the routes twice"),
            ("[\"appt-3\",\"appt-2\"]", "[\"appt-3\"]", "The routes have other appointments than the host"),
            ("[\"appt-2\",\"appt-3\"]", "[\"appt-3\"]", "The routes have other appointments than the host"),
            ("[\"appt-2\",\"appt-3\"]", "[\"appt-3\",\"hold-1\"]", "The routes have other appointments than the host"),
            (",\"hold-1\"]", "]", "Hold hold-1 is not on the route of its technician"),
            (
                "\"technicianId\":\"tech-1\"",
                "\"technicianId\":\"tech-2\"",
                "Hold hold-1 is not on the route of its technician",
            ),
        ],
    );
}

fn now() -> Instant {
    Instant::parse("2026-10-11T12:00:00Z").expect("an instant")
}

/// What is stored: a slot after the first technician's appointment, and an exchange of the second one's, which the host does
/// not know of.
fn stored() -> DayState {
    json::read(DAY, DayState::read).expect("a day")
}

/// The host's day with these technicians, their versions and appointments.
fn host(technicians: &[(&str, i64, &[&str])]) -> HostDay {
    let days = technicians.iter().map(|&(id, version, visits)| {
        let visits = visits.iter().map(|&visit| visit.to_owned()).collect();
        (id.to_owned(), HostRoute { version: Version(Instant::from_nanoseconds(version)), visits })
    });
    HostDay(days.collect())
}

/// The state that the scheduler goes on with for another job, in short: what is on each route, and why slots ended.
fn next(host: &HostDay, stored: DayState) -> (Vec<Vec<String>>, BTreeMap<String, Ending>) {
    let next = host.reconcile(Some(stored), Some("another job"), now());
    (next.state.technicians.into_values().map(|technician| technician.route).collect(), next.ended)
}

const FIRST: &[&str] = &["appt-1"];
const SECOND: &[&str] = &["appt-2", "appt-3"];

#[test]
fn a_slot_stands_while_the_host_has_what_is_expected() {
    let same = host(&[("tech-1", 5, FIRST), ("tech-2", 0, SECOND)]);
    assert_eq!(same.reconcile(Some(stored()), None, now()).state, stored());
    // The host has written something else about the first day, and there is a third.
    let later = host(&[("tech-1", 6, FIRST), ("tech-2", 0, SECOND), ("tech-3", 9, &["appt-4"])]);
    let next = later.reconcile(Some(stored()), None, now());
    assert_eq!((&next.state.holds, next.ended.len()), (&stored().holds, 0));
    let versions = |technician: &str| {
        let superseded = next.state.technicians[technician].superseded.iter().flatten();
        superseded.map(|version| version.0.nanoseconds()).collect::<Vec<_>>()
    };
    assert_eq!((versions("tech-1"), versions("tech-3")), (vec![3, 4, 5], vec![]));
    assert_eq!(next.state.technicians["tech-2"].superseded, None, "nobody knows what was before");
}

#[test]
fn a_change_loses_the_slots_only_where_a_route_depends_on_it() {
    let lost = BTreeMap::from([("hold-1".to_owned(), Ending::Lost)]);
    let strings = |routes: &[&[&str]]| {
        routes.iter().map(|route| route.iter().map(|&visit| visit.to_owned()).collect()).collect::<Vec<Vec<String>>>()
    };
    // Beneath the slot, on the route with the exchange, and when either of the technicians has gone.
    for technicians in [
        &[("tech-1", 6, &["appt-1", "appt-4"][..]), ("tech-2", 0, SECOND)][..],
        &[("tech-1", 5, FIRST), ("tech-2", 1, &["appt-3"])],
        &[("tech-1", 5, FIRST)],
        &[("tech-2", 0, SECOND)],
    ] {
        let routes: Vec<&[&str]> = technicians.iter().map(|&(_, _, visits)| visits).collect();
        assert_eq!(next(&host(technicians), stored()), (strings(&routes), lost.clone()), "{technicians:?}");
    }
    let mut free = stored();
    free.technicians.get_mut("tech-2").expect("a technician").route.reverse();
    let changed = host(&[("tech-1", 5, FIRST), ("tech-2", 1, &["appt-3"])]);
    assert_eq!(next(&changed, free.clone()), (strings(&[&["appt-1", "hold-1"], &["appt-3"]]), BTreeMap::new()));
    let gone = host(&[("tech-1", 5, FIRST)]);
    assert_eq!(next(&gone, free), (strings(&[&["appt-1", "hold-1"]]), BTreeMap::new()));
}

#[test]
fn a_host_that_makes_the_same_move_itself_has_changed_the_routes() {
    // The move is between two technicians, and the slot is on the route of a third.
    let mut moved = stored();
    moved.technicians.get_mut("tech-2").expect("a technician").route = vec!["appt-3".into()];
    let mut third = moved.technicians["tech-2"].clone();
    (third.expected, third.route) = (vec![], vec!["appt-2".into()]);
    moved.technicians.insert("tech-3".into(), third);
    assert_eq!(moved.check(), Ok(()));
    let host = host(&[("tech-1", 5, FIRST), ("tech-2", 1, &["appt-3"]), ("tech-3", 1, &["appt-2"])]);
    let (routes, ended) = next(&host, moved);
    assert_eq!((routes.concat().len(), ended.len()), (3, 1), "{routes:?}");
}

#[test]
fn an_appointment_with_the_id_of_a_slot_takes_its_place() {
    let host = host(&[("tech-1", 5, FIRST), ("tech-2", 0, SECOND), ("tech-3", 9, &["hold-1"])]);
    let (routes, ended) = next(&host, stored());
    assert_eq!((routes.concat().len(), ended), (4, BTreeMap::from([("hold-1".into(), Ending::Lost)])), "{routes:?}");
}

#[test]
fn a_slot_ends_with_its_time_and_with_a_new_search_for_its_job() {
    let same = host(&[("tech-1", 5, FIRST), ("tech-2", 0, SECOND)]);
    let ends = Instant::parse("2026-10-11T12:10:00Z").expect("an instant");
    let ended = |job, now| {
        let next = same.reconcile(Some(stored()), job, now);
        // What was moved for a slot stays where it is.
        assert_eq!(next.state.technicians["tech-2"].route, ["appt-3", "appt-2"]);
        assert_eq!(next.state.holds.is_empty(), next.ended.contains_key("hold-1"));
        next.ended.get("hold-1").copied()
    };
    assert_eq!(ended(Some("another job"), now()), None);
    assert_eq!(ended(Some("job-1"), now()), Some(Ending::Superseded));
    assert_eq!(ended(None, ends), Some(Ending::Expired));
    let refused = same.without_holds(same.reconcile(Some(stored()), None, now()));
    assert_eq!(refused.ended, BTreeMap::from([("hold-1".into(), Ending::Lost)]));
    assert_eq!(refused.state.technicians["tech-2"].route, SECOND);
}

#[test]
fn a_snapshot_from_before_is_late() {
    let date = Date::parse("2026-10-12").expect("a date");
    let outdated = |technicians: &[(&str, i64, &[&str])], now| {
        let days = host(technicians).outdated(&stored(), date, now);
        let versions = days.into_iter().map(|day| (day.technician_id, day.last_modified.nanoseconds()));
        versions.collect::<Vec<_>>()
    };
    // It has a version that the host has left behind.
    assert_eq!(outdated(&[("tech-1", 4, FIRST), ("tech-3", 4, FIRST)], now()), [("tech-1".into(), 5)]);
    assert_eq!(outdated(&[("tech-1", 5, FIRST), ("tech-2", 0, SECOND)], now()), []);
    // Or the appointments from before a receipt, as long as the host is expected to write it.
    let before: &[&str] = &["appt-3"];
    assert_eq!(outdated(&[("tech-2", 0, before)], now()), [("tech-2".into(), 0)]);
    assert_eq!(outdated(&[("tech-2", 1, before)], now()), []);
    let until = Instant::parse("2026-10-11T12:05:00Z").expect("an instant");
    assert_eq!(outdated(&[("tech-2", 0, before)], until), []);
}

#[test]
fn waits_for_a_receipt_until_the_host_has_written() {
    let waits = |version, now| {
        let host = host(&[("tech-1", 5, FIRST), ("tech-2", version, SECOND)]);
        host.reconcile(Some(stored()), None, now).state.technicians["tech-2"].unwritten.is_some()
    };
    let until = Instant::parse("2026-10-11T12:05:00Z").expect("an instant");
    assert_eq!([waits(0, now()), waits(1, now()), waits(0, until)], [true, false, false]);
}

#[test]
fn remembers_the_last_32_versions() {
    let mut state = stored();
    for version in 6..=40 {
        let host = host(&[("tech-1", version, FIRST), ("tech-2", 0, SECOND)]);
        state = host.reconcile(Some(state), None, now()).state;
    }
    let superseded = state.technicians["tech-1"].superseded.iter().flatten();
    assert!(superseded.map(|version| version.0.nanoseconds()).eq(8..=39));
    // A host whose clock goes back can have a version again. It is then the current one and no earlier one.
    let again = host(&[("tech-1", 9, FIRST), ("tech-2", 0, SECOND)]).reconcile(Some(state), None, now()).state;
    let superseded = again.technicians["tech-1"].superseded.iter().flatten();
    assert!(superseded.map(|version| version.0.nanoseconds()).eq([8].into_iter().chain(10..=40)));
}
