//! Requests for offers.

use crate::common::serve;
use crate::host::{Roads, until};
use crate::office::{Office, holds, job, later, list, routes, text};
use crate::replica::Replica;
use axum::Router;
use axum::http::Method;
use axum::routing::get;
use futures_util::future::join_all;
use serde_json::{Value, json};
use service::time::Instant;
use std::collections::BTreeSet;
use std::time::Duration;
use tokio::time::sleep;
use uuid::Uuid;

#[tokio::test]
#[ignore = "needs a database"]
async fn finds_offers_and_holds_their_slots() {
    let office = Office::new(6, 2, &[]).await;
    let request = office.search(&job("job", 60));
    let answer = office.post("offers", &request).await;
    assert_eq!(answer.status, 201, "{answer:?}");
    let set = answer.json();
    let offers = list(&set["offers"]);
    assert_eq!(offers.len(), 4, "{set}");
    let starts: Vec<&str> = offers.iter().map(|offer| text(&offer["window"]["start"])).collect();
    assert!(starts.is_sorted() && starts.iter().collect::<BTreeSet<_>>().len() == 4, "{starts:?}");
    let shift = &office.facts["technicianDays"][0]["shift"];
    for offer in offers {
        let (start, end) = (text(&offer["window"]["start"]), text(&offer["window"]["end"]));
        assert_eq!(
            (later(start, 120).as_str(), &start[14..], &offer["serviceDate"]),
            (end, "00:00Z", &json!(office.dates[0]))
        );
        assert!(start >= text(&shift["start"]) && end <= text(&shift["end"]), "{offer} in {shift}");
    }
    assert_eq!(
        (&set["searchComplete"], &set["refinement"], &set["incompleteDates"]),
        (&json!(true), &json!("COMPLETE"), &json!([]))
    );
    assert_eq!((&set["regularWindowsFound"], &set["skippedTechnicianDays"]), (&json!(8), &json!([])));
    assert!(set["stageTimings"]["insertionMs"].is_u64() && set["stageTimings"]["refinementMs"].is_u64());
    let left = Instant::parse(text(&set["expiresAt"])).expect("a moment").floor() - Instant::now().floor();
    assert!((570..=600).contains(&left), "held for {left} seconds");

    // Each slot is on a route, between the visits that the host has.
    let (version, state) = office.day(&office.dates[0]).await;
    assert_eq!(version, 1);
    let held = holds(&state);
    let mut on_routes: Vec<&str> = routes(&state).concat();
    on_routes.sort_unstable();
    let visits = (0..6).map(|visit| format!("visit-{visit}"));
    let mut all: Vec<String> = visits.chain(held.iter().map(|(slot, _)| (*slot).clone())).collect();
    all.sort_unstable();
    assert_eq!(on_routes, all);
    for (_, hold) in &held {
        let offer = offers.iter().find(|offer| offer["offerId"] == hold["offerId"]).expect("its offer");
        assert_eq!((&hold["windowStart"], &hold["windowEnd"]), (&offer["window"]["start"], &offer["window"]["end"]));
        assert_eq!(
            (&hold["jobId"], &hold["expiresAt"], &hold["source"]),
            (&json!("job"), &set["expiresAt"], &json!("HOST"))
        );
        let arrival = text(&hold["plannedStart"]);
        assert!(arrival >= text(&hold["windowStart"]) && arrival < text(&hold["windowEnd"]), "{hold}");
    }
    assert_eq!(office.standing(&set).await, ("ACTIVE".into(), vec!["HELD".to_owned(); 4]));
    assert_eq!(office.host.stored(&request).await, Some(("COMPLETED".into(), Some(201))));

    // The same request gets the same answer, and its ID cannot be used for another one.
    assert_eq!(office.post("offers", &request).await.body, answer.body);
    let mut other = request.clone();
    other["offerLimit"] = 3.into();
    let message = office.post("offers", &other).await.problem(400, "INVALID_REQUEST", None);
    assert_eq!(message, "requestId was already used with a different request");
    assert_eq!(office.day(&office.dates[0]).await.0, 1);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_new_search_for_a_job_ends_the_last_one() {
    let mut office = Office::new(6, 2, &[]).await;
    office.extend(1);
    let (work, dates) = (job("job", 60), office.dates.clone());
    let first = office.offers(&work).await;
    let old = text(&first["offers"][0]["offerId"]).to_owned();
    assert_eq!(office.select(&old).await.status, 200);
    let second = office.offers(&work).await;
    assert_eq!(office.standing(&first).await.0, "SUPERSEDED");
    assert_eq!(office.standing(&first).await.1[0], "SUPERSEDED");
    let message = office.select(&old).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The offer set is superseded");
    let mut held = Vec::new();
    for date in &dates {
        let (_, state) = office.day(date).await;
        held.extend(holds(&state).into_iter().map(|(_, hold)| hold["offerSetId"].clone()));
    }
    assert_eq!(held, vec![second["offerSetId"].clone(); 4], "only the new ones are held");

    // A date that the new search does not cover is not left out.
    let held_on = |state: &Value| holds(state).len();
    let before = [held_on(&office.day(&dates[0]).await.1), held_on(&office.day(&dates[1]).await.1)];
    assert_eq!(before.iter().sum::<usize>(), 4);
    let third = office.post("offers", &office.search_on(&dates[1], &work)).await;
    assert_eq!(third.status, 201, "{third:?}");
    let (first_date, second_date) = (office.day(&dates[0]).await.1, office.day(&dates[1]).await.1);
    assert_eq!((held_on(&first_date), held_on(&second_date)), (0, 4));
    assert_eq!(routes(&first_date).concat().len(), 6, "what was moved for the slots stays where it is");
    assert_eq!(office.standing(&second).await, ("SUPERSEDED".into(), vec!["SUPERSEDED".to_owned(); 4]));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn the_next_customer_is_offered_what_is_left() {
    let office = Office::new(4, 2, &[]).await;
    let mut offered = Vec::new();
    for number in 0..5 {
        let set = office.offers(&job(&format!("job-{number}"), 90)).await;
        assert_eq!(set["searchComplete"], true);
        offered.extend(list(&set["offers"]).iter().map(|offer| text(&offer["offerId"]).to_owned()));
        let (_, state) = office.day(&office.dates[0]).await;
        let held = holds(&state);
        assert_eq!(routes(&state).concat().len(), 4 + held.len());
        let held: BTreeSet<&str> = held.iter().map(|(_, hold)| text(&hold["offerId"])).collect();
        assert_eq!(held, offered.iter().map(String::as_str).collect());
    }
    // Two shifts of nine hours have room for ten such jobs at the most, beside four short visits.
    assert!((5..=10).contains(&offered.len()), "{} slots are held", offered.len());
    let (version, _) = office.day(&office.dates[0]).await;
    let none = office.offers(&job("job-5", 240)).await;
    assert_eq!((&none["offers"], &none["searchComplete"]), (&json!([]), &json!(true)));
    assert_eq!(office.day(&office.dates[0]).await.0, version, "a search without offers changes nothing");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn searches_at_the_same_time_do_not_lose_slots() {
    let office = Office::new(6, 3, &[("SCHEDULER_DB_POOL_SIZE", "10")]).await;
    office.roads.hold(true);
    let mut requests: Vec<Value> = (0..6).map(|number| office.search(&job(&format!("job-{number}"), 30))).collect();
    requests.iter_mut().for_each(|request| request["offerLimit"] = 1.into());
    let release = async {
        let started = r#"SELECT count(*) FROM api_request WHERE "tenantId" = $1"#;
        let database = &office.host.database;
        until(async || {
            database.query_one(started, &[&office.host.tenant]).await.expect("the store").get::<_, i64>(0) == 6
        })
        .await;
        office.roads.hold(false);
    };
    // Each time that one of them has to begin again another was stored, so none begins more than six times.
    let search = async |request: &Value| {
        let answer = office.post("offers", request).await;
        assert_eq!(answer.status, 201, "{answer:?}");
        answer.json()
    };
    let (sets, ()) = tokio::join!(join_all(requests.iter().map(search)), release);
    let (version, state) = office.day(&office.dates[0]).await;
    let held: BTreeSet<&str> = holds(&state).iter().map(|(_, hold)| text(&hold["offerId"])).collect();
    let offered: BTreeSet<&str> = sets.iter().map(|set| text(&set["offers"][0]["offerId"])).collect();
    assert_eq!((version, held.len(), held), (6, 6, offered));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn searches_for_one_job_at_the_same_time_leave_one() {
    let office = Office::new(6, 2, &[("SCHEDULER_DB_POOL_SIZE", "10")]).await;
    let work = job("job", 60);
    let search = async || {
        let request = office.search(&work);
        until(async || matches!(office.post("offers", &request).await.status, 201)).await;
        office.post("offers", &request).await.json()
    };
    let sets = join_all((0..4).map(|_| search())).await;
    let standing = join_all(sets.iter().map(|set| office.standing(set))).await;
    let last: Vec<usize> = (0..4).filter(|&number| standing[number].0 == "ACTIVE").collect();
    assert_eq!(last.len(), 1, "{standing:?}");
    let (_, state) = office.day(&office.dates[0]).await;
    let held = holds(&state);
    assert_eq!(held.len(), 4);
    for (number, (whole, offers)) in standing.iter().enumerate() {
        let how = if last.contains(&number) { ["ACTIVE", "HELD"] } else { ["SUPERSEDED", "SUPERSEDED"] };
        assert_eq!((whole.as_str(), offers), (how[0], &vec![how[1].to_owned(); 4]));
    }
    assert!(held.iter().all(|(_, hold)| hold["offerSetId"] == sets[last[0]]["offerSetId"]), "{state}");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_search_ends_slots_that_it_did_not_know_of() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let replica = Replica::new("rival", &roads, &[]).await;
    let mut office = Office::of(replica.client(&replica.host.base).await, roads, 6, 2);
    office.extend(1);
    let (work, dates) = (job("job", 60), office.dates.clone());
    let slots = async || [holds(&office.day(&dates[0]).await.1).len(), holds(&office.day(&dates[1]).await.1).len()];
    // Another search for the job has found slots on the second date and is about to store them.
    let rival = office.post("offers", &office.search_on(&dates[1], &work)).await.json();
    let offers = |from: &str, to: &str| {
        format!(r#"UPDATE api_booking_offer SET status = '{to}' WHERE "tenantId" = $1 AND status = '{from}'"#)
    };
    office.change(&offers("HELD", "LOST")).await;
    // It has the lock that whoever stores something for the job needs, in Java as well.
    let (tenant, database) = (&office.host.tenant, &replica.host.database);
    let lock = format!("(hashtextextended('booking-job:{}:{tenant}:job', 0))", tenant.len());
    database.batch_execute(&format!("SELECT pg_advisory_lock{lock}")).await.expect("a lock");
    let store = async {
        replica.waits().await;
        sleep(Duration::from_millis(50)).await;
        office.change(&offers("LOST", "HELD")).await;
        database.batch_execute(&format!("SELECT pg_advisory_unlock{lock}")).await.expect("no lock");
    };
    let request = office.search_on(&dates[0], &work);
    let (answer, ()) = tokio::join!(office.post("offers", &request), store);
    assert_eq!(answer.status, 201, "{answer:?}");
    let storing = r#"scheduler_request_phase_seconds_sum{operation="POST /api/v1/booking/offers",phase="commit"}"#;
    assert!(replica.number(storing).is_some_and(|seconds| seconds >= 0.05), "the time for storing is known");
    assert_eq!(slots().await, [4, 0]);
    assert_eq!(office.standing(&rival).await, ("SUPERSEDED".into(), vec!["SUPERSEDED".to_owned(); 4]));

    // Nor does a slot of the job stay when somebody else writes its date in between.
    office.race(&format!(r#"NEW."serviceDate" = '{}' AND nextval('tries') = 1"#, dates[0])).await;
    let answer = office.post("offers", &office.search_on(&dates[1], &work)).await;
    assert_eq!((answer.status, office.tries().await, slots().await), (201, 2, [0, 4]));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn leaves_out_a_date_that_only_the_host_has_changed() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let replica = Replica::new("hasty", &roads, &[]).await;
    let mut office = Office::of(replica.client(&replica.host.base).await, roads, 6, 2);
    office.extend(1);
    office.stand_still();
    let (work, tomorrow) = (job("job", 120), office.dates[1].clone());
    office.offers(&work).await;
    let (version, before) = office.day(&tomorrow).await;
    assert_eq!(holds(&before).len(), 1);
    // Now nobody has time for a window there, and somebody else always writes that date first.
    for day in office.facts["technicianDays"].as_array_mut().expect("a list") {
        if day["serviceDate"] == json!(tomorrow) {
            day["shift"]["end"] = later(text(&day["shift"]["start"]), 60).into();
            day["lastModified"] = Instant::now().to_string().into();
        }
    }
    office.race(&format!(r#"NEW."serviceDate" = '{tomorrow}' AND nextval('tries') > 0"#)).await;
    let set = office.offers(&job("next", 60)).await;
    let offers = list(&set["offers"]);
    assert!(offers.len() == 4 && offers.iter().all(|offer| offer["serviceDate"] == json!(office.dates[0])), "{set}");
    assert_eq!((office.tries().await, office.day(&tomorrow).await), (1, (version + 1, before)), "only they wrote it");

    // The job's own slot there has to end with its new search.
    let message = office.post("offers", &office.search(&work)).await.problem(429, "BUSY", Some("1"));
    assert_eq!((message.as_str(), office.tries().await), ("Other bookings kept changing these dates; retry", 21));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn begins_again_when_a_date_has_changed() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let replica = Replica::new("restless", &roads, &[]).await;
    let office = Office::of(replica.host, roads, 6, 2);
    let set = office.offers(&job("job", 60)).await;
    let hold = office.select(text(&set["offers"][0]["offerId"])).await.json();
    let slot = text(&hold["holdId"]);
    let before = office.day(&office.dates[0]).await;
    office.race("nextval('tries') > 0").await;
    let request = office.search(&job("next", 60));
    let message = office.post("offers", &request).await.problem(429, "BUSY", Some("1"));
    assert_eq!((message.as_str(), office.tries().await), ("Other bookings kept changing these dates; retry", 20));
    assert_eq!(office.host.stored(&request).await, None, "the same request may come again");
    let message = office.confirm(slot, &office.dates[0]).await.problem(429, "BUSY", Some("1"));
    assert_eq!((message.as_str(), office.tries().await), ("Other bookings kept changing this date; retry", 40));
    assert_eq!(office.day(&office.dates[0]).await, before);

    office.race("nextval('tries') % 20 <> 0").await;
    assert_eq!(office.post("offers", &request).await.status, 201);
    assert_eq!(office.tries().await, 20);
    assert_eq!(office.confirm(slot, &office.dates[0]).await.status, 200);
    assert_eq!((office.tries().await, holds(&office.day(&office.dates[0]).await.1).len()), (40, 4));
}

/// Puts the first pass's roads into the store, so that only the second pass asks for more.
async fn first_pass(office: &mut Office) {
    office.facts["policy"]["bookingRefinementMs"] = 0.into();
    let set = office.offers(&job("first", 30)).await;
    let told = (&set["refinement"], &set["searchComplete"], &set["stageTimings"]["refinementMs"]);
    assert_eq!(told, (&json!("SKIPPED"), &json!(true), &Value::Null));
    assert_eq!(office.release(text(&set["offers"][0]["offerId"])).await.status, 200);
    office.facts["policy"].as_object_mut().expect("an object").remove("bookingRefinementMs");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn does_without_the_second_pass_when_it_fails() {
    let mut office = Office::new(6, 2, &[]).await;
    first_pass(&mut office).await;
    office.roads.lose(true);
    let set = office.offers(&job("job", 30)).await;
    assert_eq!((&set["refinement"], &set["searchComplete"]), (&json!("UNAVAILABLE"), &json!(true)));
    assert_eq!((&set["incompleteDates"], &set["refinementStop"]), (&json!([]), &Value::Null));
    assert_eq!(list(&set["offers"]).len(), 4);
    // With so few windows that the second pass is needed, the search is not complete without it.
    office.facts["policy"]["regularWindowThreshold"] = 8.into();
    let set = office.offers(&job("job", 30)).await;
    assert_eq!((&set["refinement"], &set["searchComplete"]), (&json!("UNAVAILABLE"), &json!(false)));
    assert_eq!((&set["incompleteDates"], &set["regularWindowsFound"]), (&json!(office.dates), &json!(8)));
    assert_eq!(list(&set["offers"]).len(), 4);
    office.roads.lose(false);
    let set = office.offers(&job("job", 30)).await;
    assert_eq!((&set["refinement"], &set["searchComplete"]), (&json!("COMPLETE"), &json!(true)));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn roads_of_two_maps_do_not_go_together() {
    let office = Office::new(6, 2, &[]).await;
    office.roads.change(&format!("map-{}", Uuid::new_v4()));
    let set = office.offers(&job("job", 30)).await;
    assert_eq!((&set["refinement"], &set["searchComplete"]), (&json!("UNAVAILABLE"), &json!(true)));
    assert_eq!(list(&set["offers"]).len(), 4);
    assert_eq!(office.offers(&job("job", 30)).await["refinement"], "COMPLETE");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn ends_the_second_pass_in_time() {
    // Two of five seconds are for searching, and the rest is more than a busy machine needs to store the offers.
    let mut office = Office::new(6, 2, &[("SCHEDULER_BOOKING_PUBLISH_RESERVE_MS", "3000")]).await;
    first_pass(&mut office).await;
    office.roads.hold(true);
    office.facts["policy"]["bookingRefinementMs"] = 50.into();
    let set = office.offers(&job("job", 30)).await;
    assert_eq!((&set["refinement"], &set["refinementStop"]), (&json!("SHORTENED"), &json!("CAP")));
    assert_eq!((&set["searchComplete"], &set["incompleteDates"]), (&json!(true), &json!([])));
    let took = set["stageTimings"]["refinementMs"].as_i64().expect("a number");
    assert!((50..2000).contains(&took), "{took} ms");
    // A second pass that is needed has all the time that the search has.
    office.facts["policy"]["regularWindowThreshold"] = 8.into();
    let set = office.offers(&job("job", 30)).await;
    assert_eq!((&set["refinement"], &set["refinementStop"]), (&json!("SHORTENED"), &json!("DEADLINE")));
    assert_eq!((&set["searchComplete"], &set["incompleteDates"]), (&json!(false), &json!(office.dates)));
    let took = set["stageTimings"]["refinementMs"].as_i64().expect("a number");
    assert!((51..2000).contains(&took), "{took} ms");
    assert_eq!(list(&set["offers"]).len(), 4, "the first pass found them");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn searches_take_turns() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let settings = [("SCHEDULER_BOOKING_CONCURRENT_LIMIT", "1"), ("SCHEDULER_DB_POOL_SIZE", "6")];
    let replica = Replica::new("turns", &roads, &settings).await;
    let load = |name: &str| replica.number(&format!("scheduler_admission_{name}"));
    let mut office = Office::of(replica.client(&replica.host.base).await, roads, 6, 2);
    // Somebody waits while the first one searches, so it leaves out what it can do without.
    for (number, threshold, refinement) in [(1.0, 2, "SHED"), (2.0, 8, "COMPLETE")] {
        // New places each time, so that the first one has to wait for roads.
        for day in office.facts["technicianDays"].as_array_mut().expect("a list") {
            day["start"]["lat"] = (41.21 + 0.01 * number).into();
            day["lastModified"] = Instant::now().to_string().into();
        }
        office.roads.hold(true);
        office.facts["policy"]["bookingDeadlineMs"] = 5000.into();
        office.facts["policy"]["regularWindowThreshold"] = threshold.into();
        let first = office.search(&job("first", 30));
        let second = office.search(&job("second", 30));
        office.facts["policy"]["bookingDeadlineMs"] = 1000.into();
        let late = office.search(&job("late", 30));
        let others = async {
            until(async || load("active") == Some(1.0)).await;
            // Whoever gets no turn while there is time to search has to come again.
            let message = office.post("offers", &late).await.problem(429, "BUSY", Some("1"));
            assert_eq!((message.as_str(), load("queued")), ("Search capacity exhausted", Some(0.0)));
            assert_eq!(replica.number("scheduler_admission_rejections_total"), Some(number));
            assert_eq!(office.host.stored(&late).await, None);
            let release = async {
                until(async || load("queued") == Some(1.0)).await;
                office.roads.hold(false);
            };
            tokio::join!(office.post("offers", &second), release).0
        };
        let (first, second) = tokio::join!(office.post("offers", &first), others);
        assert_eq!((first.status, &first.json()["refinement"]), (201, &json!(refinement)), "{first:?}");
        assert_eq!((second.status, &second.json()["refinement"]), (201, &json!("COMPLETE")), "{second:?}");
        assert_eq!(replica.number("scheduler_booking_refinement_shed_total"), Some(1.0));
        assert_eq!((load("active"), load("queued")), (Some(0.0), Some(0.0)));
    }
    let phase = |phase: &str| {
        let labels = format!(r#"operation="POST /api/v1/booking/offers",phase="{phase}""#);
        replica.number(&format!("scheduler_request_phase_seconds_count{{{labels}}}"))
    };
    assert_eq!([phase("queue"), phase("routing"), phase("commit")], [Some(4.0); 3], "all but those without a turn");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_search_ends_when_its_time_is_over_or_the_host_cancels_it() {
    let mut office = Office::new(6, 2, &[]).await;
    office.roads.hold(true);
    let request = office.search(&job("job", 30));
    let path = format!("/api/v1/requests/{}", text(&request["requestId"]));
    let cancel = async {
        until(async || office.host.stored(&request).await.is_some()).await;
        let answer = office.host.call(Method::DELETE, &path, Some(&office.host.token), "").await;
        assert_eq!(answer.status, 202, "{answer:?}");
    };
    let (answer, ()) = tokio::join!(office.post("offers", &request), cancel);
    let message = answer.problem(409, "CANCELLED", None);
    assert!(message.starts_with("The request was cancelled; nothing was stored"), "{message}");
    office.facts["policy"]["bookingDeadlineMs"] = 1000.into();
    let late = office.search(&job("job", 30));
    let message = office.post("offers", &late).await.problem(503, "CALCULATION_UNAVAILABLE", None);
    assert_eq!(message, "The booking search found nothing before its deadline");
    office.roads.hold(false);
    office.roads.lose(true);
    let message = office.post("offers", &request).await.problem(503, "ROUTING_UNAVAILABLE", None);
    assert_eq!(message, "Road routing unavailable");
    for request in [&request, &late] {
        assert_eq!(office.host.stored(request).await, None);
    }
    assert_eq!(office.day(&office.dates[0]).await, (0, Value::Null));
    office.roads.lose(false);
    assert_eq!(office.post("offers", &request).await.status, 201, "the same request begins again");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn leaves_a_technician_out_whose_day_does_not_hold() {
    let mut office = Office::new(6, 2, &[]).await;
    let date = office.dates[0].clone();
    // The first visit of one technician is over before they come to work.
    let shift = office.facts["technicianDays"][0]["shift"]["start"].clone();
    let late = office.facts["appointments"].as_array_mut().expect("a list");
    let late = late.iter_mut().find(|visit| visit["technicianId"] == "tech-0").expect("a visit");
    let window = json!({ "start": later(text(&shift), -120), "end": later(text(&shift), -60) });
    let window = std::mem::replace(&mut late["window"], window);
    let set = office.offers(&job("job", 60)).await;
    let skipped = list(&set["skippedTechnicianDays"]);
    assert_eq!(skipped.len(), 1, "{set}");
    assert_eq!(
        (&skipped[0]["technicianId"], &skipped[0]["serviceDate"], &skipped[0]["reason"]),
        (&json!("tech-0"), &json!(date), &json!("CURRENT_ROUTE_INFEASIBLE"))
    );
    let message = text(&skipped[0]["message"]);
    assert!(
        message.starts_with("This technician-day arrives ") && message.ends_with(", so nothing is offered on it"),
        "{message}"
    );
    assert_eq!((list(&set["offers"]).len(), &set["searchComplete"]), (4, &json!(true)));
    let (_, state) = office.day(&date).await;
    assert!(holds(&state).iter().all(|(_, hold)| hold["technicianId"] == "tech-1"), "{state}");
    assert_eq!(state["technicians"]["tech-0"]["route"], json!(office.order("tech-0")));

    // It does not keep the slots of the other technician from being confirmed either.
    let hold = office.select(text(&set["offers"][0]["offerId"])).await.json();
    let receipt = office.confirm(text(&hold["holdId"]), &date).await;
    assert_eq!(receipt.status, 200, "{receipt:?}");
    let receipt = receipt.json();
    let days: Vec<&Value> = list(&receipt["technicianDays"]).iter().map(|day| &day["technicianId"]).collect();
    assert_eq!(days, [&json!("tech-1")]);
    assert_eq!(list(&receipt["assignments"]).len(), office.order("tech-1").len() + 1);

    // Neither does one with a visit that no road leads to.
    let late = office.facts["appointments"].as_array_mut().expect("a list");
    let late = late.iter_mut().find(|visit| visit["technicianId"] == "tech-0").expect("a visit");
    late["window"] = window;
    late["location"] = json!({ "lat": 42.5, "lng": -96.0 });
    office.change_day("tech-0", |_| {});
    office.facts["technicianDays"].as_array_mut().expect("a list").retain(|day| day["technicianId"] == "tech-0");
    office.facts["appointments"].as_array_mut().expect("a list").retain(|visit| visit["technicianId"] == "tech-0");
    let set = office.offers(&job("next", 60)).await;
    let message = &set["skippedTechnicianDays"][0]["message"];
    assert_eq!(message, "This technician-day has 2 legs with no road, so nothing is offered on it");
    assert_eq!(
        (&set["offers"], &set["searchComplete"], &set["incompleteDates"]),
        (&json!([]), &json!(true), &json!([]))
    );
}

#[tokio::test]
#[ignore = "needs a database"]
async fn says_why_nothing_can_be_searched() {
    let office = Office::new(6, 2, &[]).await;
    let day = |days: i64| Instant::now().minutes_after(days * 1440).to_string()[..10].to_owned();
    let mut request = office.search(&job("job", 60));
    request["horizon"]["firstDate"] = day(-2).into();
    let answer = office.post("offers", &request).await;
    let message = answer.problem(422, "INCOMPLETE_FACTS", None);
    assert_eq!(message, format!("Routes for {} are frozen from 6 a.m. local time; book from a later date", day(-2)));
    assert_eq!(office.host.stored(&request).await, Some(("COMPLETED".into(), Some(422))));
    assert_eq!(office.post("offers", &request).await.body, answer.body);

    let mut request = office.search(&job("job", 60));
    request["snapshot"]["metroId"] = "lincoln".into();
    let message = office.post("offers", &request).await.problem(422, "INCOMPLETE_FACTS", None);
    assert_eq!(message, "No routing service is configured for metro lincoln");
    let message = office.post("offers", &json!({})).await.problem(400, "INVALID_REQUEST", None);
    assert!(message.starts_with("Missing "), "{message}");
    assert_eq!(office.host.call(Method::POST, "/api/v1/booking/offers", None, "{}").await.status, 401);
    // Nobody can do the job, or nobody works at all.
    let mut request = office.search(&job("job", 60));
    request["job"]["serviceId"] = "nobody does this".into();
    let mut empty = office.search(&job("job", 60));
    empty["snapshot"]["technicianDays"] = json!([]);
    empty["snapshot"]["appointments"] = json!([]);
    for request in [request, empty] {
        let answer = office.post("offers", &request).await;
        assert_eq!(answer.status, 201, "{answer:?}");
        let set = answer.json();
        assert_eq!(
            (&set["offers"], &set["searchComplete"], &set["regularWindowsFound"]),
            (&json!([]), &json!(true), &json!(0))
        );
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn offers_as_many_windows_of_the_length_as_the_host_asks_for() {
    let mut office = Office::new(6, 2, &[]).await;
    office.extend(2);
    let mut request = office.search(&job("job", 60));
    request["offerLimit"] = 3.into();
    request["windowHours"] = 5.into();
    let set = office.post("offers", &request).await.json();
    let windows: Vec<&Value> = list(&set["offers"]).iter().map(|offer| &offer["window"]).collect();
    assert_eq!(windows.len(), 3, "{set}");
    assert!(windows.iter().all(|window| later(text(&window["start"]), 300) == text(&window["end"])), "{set}");
    // Shifts of nine hours have room for five windows of five hours that start on the hour.
    assert_eq!(set["regularWindowsFound"], 15);
    let mut held = 0;
    for date in &office.dates {
        let (_, state) = office.day(date).await;
        held += if state.is_null() { 0 } else { holds(&state).len() };
    }
    assert_eq!(held, 3);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn moves_other_visits_when_there_is_no_room() {
    let office = Office::new(6, 2, &[]).await;
    let set = office.offers(&job("job", 470)).await;
    assert_eq!((&set["regularWindowsFound"], &set["refinement"]), (&json!(0), &json!("COMPLETE")));
    assert_eq!((list(&set["offers"]).len(), &set["searchComplete"]), (1, &json!(true)), "{set}");
    let (_, state) = office.day(&office.dates[0]).await;
    let (slot, hold) = holds(&state)[0];
    let own = &state["technicians"][text(&hold["technicianId"])];
    assert!(list(&own["route"]).contains(&json!(slot)) && own["route"] != own["expected"], "{state}");
    let moved = list(&own["expected"]).iter().filter(|visit| !list(&own["route"]).contains(visit)).count();
    assert!((1..=2).contains(&moved), "{moved} visits have a new technician");
    // The host has nothing to write yet.
    let technicians = state["technicians"].as_object().expect("technicians");
    assert!(technicians.values().all(|technician| technician["unwritten"].is_null()), "{state}");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn asks_only_for_the_roads_near_the_job() {
    // Between the homes and visits of 8 technicians are 1,504 roads, and between those of the 6 nearest ones 840.
    let mut office = Office::new(32, 8, &[]).await;
    for visit in office.facts["appointments"].as_array_mut().expect("a list") {
        visit["plannedStart"] =
            later(text(&visit["plannedStart"]), visit["sequence"].as_i64().expect("a number")).into();
    }
    let set = office.offers(&job("job", 60)).await;
    assert_eq!((&set["refinement"], &set["searchComplete"]), (&json!("COMPLETE"), &json!(true)));
    let asked = office.roads.asked();
    assert!((840..1000).contains(&asked), "{asked} roads");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn moves_the_slots_of_others_as_well() {
    let mut office = Office::new(4, 2, &[]).await;
    for visit in office.facts["appointments"].as_array_mut().expect("a list") {
        visit["technicianId"] = "tech-1".into();
    }
    // At first, only the technician without visits can do repairs.
    let everything = json!(["service", "repair"]);
    office.facts["technicians"][0]["qualifications"] = everything.clone();
    let mut request = office.search(&job("first", 60));
    (request["job"]["serviceId"], request["offerLimit"]) = ("repair".into(), 1.into());
    let first = office.post("offers", &request).await.json();
    let (_, state) = office.day(&office.dates[0]).await;
    let (slot, hold) = holds(&state)[0];
    assert_eq!(hold["technicianId"], "tech-0");

    // Four visits are too many to move, so the other technician gets the slot to make room.
    office.facts["technicians"][1]["qualifications"] = everything;
    assert_eq!(list(&office.offers(&job("long", 470)).await["offers"]).len(), 1);
    let (_, state) = office.day(&office.dates[0]).await;
    assert_eq!((&state["holds"][slot]["technicianId"], holds(&state).len()), (&json!("tech-1"), 2));
    assert_eq!(office.standing(&first).await, ("ACTIVE".into(), vec!["HELD".into()]));
    assert_eq!(office.select(text(&hold["offerId"])).await.status, 200);
    let receipt = office.confirm(slot, &office.dates[0]).await.json();
    let own = list(&receipt["assignments"]).iter().find(|visit| visit["appointmentId"] == "first").expect("the job");
    assert_eq!(own["technicianId"], "tech-1");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn gives_slots_up_with_which_a_day_does_not_hold_any_more() {
    let mut office = Office::new(6, 2, &[]).await;
    // One technician has a visit before the shift, so the other one gets the slot.
    let shift = office.facts["technicianDays"][0]["shift"]["start"].clone();
    let visits = office.facts["appointments"].as_array_mut().expect("a list");
    visits.iter_mut().find(|visit| visit["technicianId"] == "tech-0").expect("a visit")["window"] =
        json!({ "start": later(text(&shift), -120), "end": later(text(&shift), -60) });
    let (slot, technician) = office.book(&job("job", 400), 0).await;
    assert_eq!(technician, "tech-1");
    // Every drive takes longer now. The visits of that technician still fit into the day, but not with the slot.
    office.facts["rates"]["travelBufferMinutes"] = 30.into();
    let set = office.offers(&job("next", 60)).await;
    assert_eq!(office.status(&slot).await, "LOST");
    let skipped: Vec<&Value> = list(&set["skippedTechnicianDays"]).iter().map(|day| &day["technicianId"]).collect();
    assert_eq!((skipped, list(&set["offers"]).len()), (vec![&json!("tech-0")], 4), "{set}");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn finds_the_job_by_its_address() {
    let found = json!([{
        "lat": "41.21", "lon": "-96.1",
        "address": { "house_number": "7", "road": "Main Street", "postcode": "68130", "country_code": "us" },
    }]);
    let nominatim = serve(Router::new().route("/search", get(async move || found.to_string()))).await.to_string();
    let mut office = Office::new(6, 2, &[("GEOCODING_MODE", "NOMINATIM"), ("NOMINATIM_URL", &nominatim)]).await;
    let place =
        |line: &str| json!({ "address": { "line1": line, "city": "Omaha", "state": "NE", "postalCode": "68130" } });
    let visits = office.facts["appointments"].as_array_mut().expect("a list");
    visits.iter_mut().find(|visit| visit["technicianId"] == "tech-1").expect("a visit")["location"] =
        place("8 Main St");
    let mut work = job("job", 60);
    work["location"] = place("8 Main St");
    let message = office.post("offers", &office.search(&work)).await.problem(422, "INCOMPLETE_FACTS", None);
    let what = "No coordinates and no certain address match for the job location; send coordinates to book it";
    assert_eq!(message, what);
    work["location"] = place("7 Main St");
    let set = office.offers(&work).await;
    let skipped = list(&set["skippedTechnicianDays"]);
    assert_eq!((skipped.len(), &skipped[0]["technicianId"]), (1, &json!("tech-1")), "{set}");
    assert_eq!(skipped[0]["reason"], "LOCATION_UNRESOLVED");
    let (_, state) = office.day(&office.dates[0]).await;
    let held = holds(&state);
    assert_eq!(held.len(), 4);
    for (_, hold) in held {
        assert_eq!((&hold["technicianId"], &hold["source"]), (&json!("tech-0"), &json!("NOMINATIM")));
        assert_eq!((&hold["lat"], &hold["lng"]), (&json!(41.21), &json!(-96.1)));
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn holds_nothing_for_a_request_that_was_cancelled() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let replica = Replica::new("withdrawn", &roads, &[]).await;
    let office = Office::of(replica.client(&replica.host.base).await, roads, 6, 2);
    let (slot, _) = office.book(&job("job", 60), 0).await;
    let database = &replica.host.database;
    let search = office.search(&job("next", 60));
    let confirm = json!({ "requestId": Uuid::new_v4().to_string(), "snapshot": office.facts });
    for (path, request) in [("offers".to_owned(), &search), (format!("holds/{slot}/confirm"), &confirm)] {
        let before = office.day(&office.dates[0]).await;
        // The host changes its mind when everything is worked out and waits to be written.
        let cancel = async {
            database.batch_execute("BEGIN; LOCK TABLE api_booking_day IN EXCLUSIVE MODE").await.expect("a lock");
            replica.waits().await;
            let path = format!("/api/v1/requests/{}", text(&request["requestId"]));
            assert_eq!(office.host.call(Method::DELETE, &path, Some(&office.host.token), "").await.status, 202);
            database.batch_execute("COMMIT").await.expect("no lock");
        };
        let (answer, ()) = tokio::join!(
            async {
                until(async || {
                    let locks = "SELECT count(*) FROM pg_locks WHERE mode = 'ExclusiveLock' AND granted
                        AND relation = 'api_booking_day'::regclass";
                    office.host.database.query_one(locks, &[]).await.expect("the server").get::<_, i64>(0) == 1
                })
                .await;
                office.post(&path, request).await
            },
            cancel
        );
        let message = answer.problem(409, "CANCELLED", None);
        assert!(message.starts_with("The request was cancelled; nothing was stored"), "{message}");
        assert_eq!(office.day(&office.dates[0]).await, before);
        assert_eq!(office.post(&path, request).await.status / 100, 2, "the same request begins again");
        assert_eq!(office.day(&office.dates[0]).await.0, before.0 + 1);
    }
}
