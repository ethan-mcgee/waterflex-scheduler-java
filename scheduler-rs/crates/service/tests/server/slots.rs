//! Offers that were made: the customer chooses one, and its slot becomes an appointment or is lost.

use crate::host::{Host, Roads, database};
use crate::office::{Office, holds, job, later, list, routes, text};
use crate::replica::Replica;
use futures_util::future::join_all;
use serde_json::{Value, json};
use service::time::Instant;
use uuid::Uuid;

#[tokio::test]
#[ignore = "needs a database"]
async fn a_customer_chooses_one_offer() {
    let office = Office::new(6, 2, &[]).await;
    let date = &office.dates[0];
    let set = office.offers(&job("job", 60)).await;
    let ids: Vec<&str> = list(&set["offers"]).iter().map(|offer| text(&offer["offerId"])).collect();

    let request = json!({ "requestId": Uuid::new_v4().to_string() });
    let path = format!("offers/{}/select", ids[1]);
    let answer = office.post(&path, &request).await;
    assert_eq!(answer.status, 200, "{answer:?}");
    let hold = answer.json();
    let (version, state) = office.day(date).await;
    let held = holds(&state);
    assert_eq!((version, held.len(), &held[0].1["offerId"]), (2, 1, &json!(ids[1])));
    assert_eq!(hold, json!({ "holdId": held[0].0, "offerId": ids[1], "expiresAt": set["expiresAt"] }));
    assert_eq!(routes(&state).concat().len(), 7, "the slots of the others are free again");
    let status = |one: &str, others: &str| [others, one, others, others].map(str::to_owned).to_vec();
    assert_eq!(office.standing(&set).await, ("SELECTED".into(), status("SELECTED", "RELEASED")));

    // Whoever chooses the same again has it already, and nobody can change their mind.
    assert_eq!(office.post(&path, &request).await.body, answer.body);
    assert_eq!(office.select(ids[1]).await.json(), hold);
    let message = office.select(ids[0]).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The offer set is selected");
    let other = office.post(&format!("offers/{}/select", ids[2]), &request).await;
    assert_eq!(other.problem(400, "INVALID_REQUEST", None), "requestId was already used with a different request");
    assert_eq!(office.day(date).await.0, 2);

    // Any offer of a search gives all of them back, as often as somebody asks.
    for _ in 0..2 {
        let answer = office.release(ids[3]).await;
        assert_eq!((answer.status, answer.json()), (200, json!({ "released": true })));
    }
    let (version, state) = office.day(date).await;
    assert_eq!((version, holds(&state).len(), routes(&state).concat().len()), (3, 0, 6));
    assert_eq!(office.standing(&set).await, ("RELEASED".into(), vec!["RELEASED".to_owned(); 4]));
    let message = office.select(ids[1]).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The offer set is released");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn only_one_of_several_choices_counts() {
    let office = Office::new(6, 2, &[]).await;
    let set = office.offers(&job("job", 60)).await;
    let ids: Vec<&str> = list(&set["offers"]).iter().map(|offer| text(&offer["offerId"])).collect();
    let answers = join_all(ids.iter().map(|id| office.select(id))).await;
    let (chosen, others): (Vec<_>, Vec<_>) = answers.iter().partition(|answer| answer.status == 200);
    assert_eq!((chosen.len(), others.len()), (1, 3), "{answers:?}");
    for answer in others {
        assert_eq!(answer.problem(409, "HOLD_UNAVAILABLE", None), "The offer set is selected");
    }
    let (_, state) = office.day(&office.dates[0]).await;
    let held = holds(&state);
    assert_eq!((held.len(), json!(held[0].0)), (1, chosen[0].json()["holdId"].clone()));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_chosen_slot_becomes_an_appointment() {
    let mut office = Office::new(6, 2, &[]).await;
    let date = office.dates[0].clone();
    let work = job("job", 60);
    let set = office.offers(&work).await;
    let offer = set["offers"][2].clone();
    let hold = office.select(text(&offer["offerId"])).await.json();
    let slot = text(&hold["holdId"]).to_owned();
    let answer = office.confirm(&slot, &date).await;
    assert_eq!(answer.status, 200, "{answer:?}");
    let receipt = answer.json();
    assert!(text(&receipt["receiptId"]).starts_with("rcpt-"));
    let booked = list(&receipt["assignments"]).iter().find(|visit| visit["appointmentId"] == "job").expect("the job");
    let window = &offer["window"];
    assert!(
        text(&booked["plannedStart"]) >= text(&window["start"]) && text(&booked["plannedStart"]) < text(&window["end"])
    );
    assert_eq!(later(text(&booked["plannedStart"]), 60), text(&booked["plannedEnd"]));

    // The receipt has every visit of the technician-days that it is for, and these in the version that the host has. A
    // technician-day that is not as the host has it waits for the host to write it.
    let (version, state) = office.day(&date).await;
    assert_eq!((version, holds(&state).len()), (3, 0));
    for day in list(&receipt["technicianDays"]) {
        let technician = text(&day["technicianId"]);
        let own = list(&receipt["assignments"]).iter().filter(|visit| visit["technicianId"] == technician);
        let own: Vec<&Value> = own.map(|visit| &visit["appointmentId"]).collect();
        let known = &state["technicians"][technician];
        assert_eq!((json!(own), &known["expected"]), (known["route"].clone(), &known["route"]));
        assert_eq!((&day["serviceDate"], &day["lastModified"]), (&json!(date), &json!("2026-10-11T21:04:17.123456Z")));
        let before = json!(office.order(technician));
        let waits = if known["expected"] == before { Value::Null } else { before };
        assert_eq!(known["unwritten"]["before"], waits, "{known}");
        if let Some(until) = known["unwritten"]["until"].as_str() {
            let left = Instant::parse(until).expect("a moment").floor() - Instant::now().floor();
            assert!((570..=600).contains(&left), "waits for {left} seconds");
        }
    }
    // Nobody's visits start when the host thinks that they do.
    assert_eq!(list(&receipt["technicianDays"]).len(), 2);
    assert_eq!(office.standing(&set).await.0, "CONFIRMED");
    assert_eq!(office.confirm(&slot, &date).await.body, answer.body, "another confirmation has the same receipt");
    assert_eq!(office.day(&date).await.0, 3);
    let message = office.select(text(&offer["offerId"])).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The offer set is confirmed");

    // A snapshot from before the host has written the receipt would lose the appointment.
    let late = office.post("offers", &office.search(&job("next", 60))).await;
    let message = late.problem(409, "STALE", None);
    assert!(message.starts_with("The snapshot is older than one already used for these technician-days; rebuild"));
    let changed = late.json()["changed"].clone();
    let unwritten = |day: &&Value| !state["technicians"][text(&day["technicianId"])]["unwritten"].is_null();
    let unwritten: Vec<&Value> = list(&receipt["technicianDays"]).iter().filter(unwritten).collect();
    assert_eq!(json!(unwritten), changed);
    assert!(!unwritten.is_empty());
    office.write(&receipt, &work, window);
    let next = office.offers(&job("next", 60)).await;
    assert_eq!(list(&next["offers"]).len(), 4, "{next}");
    let (version, state) = office.day(&date).await;
    assert_eq!((version, holds(&state).len()), (4, 4));
    let mut again = office.search(&work);
    again["requestId"] = Uuid::new_v4().to_string().into();
    let message = office.post("offers", &again).await.problem(400, "INVALID_REQUEST", None);
    assert_eq!(message, "job.id job is already an appointment in the snapshot");

    // The host has written everything, so that the next receipt is only about the technician with the new job, once no
    // held slot delays anybody's visits.
    assert_eq!(office.release(text(&next["offers"][0]["offerId"])).await.status, 200);
    office.stand_still();
    let (slot, technician) = office.book(&job("last", 30), 0).await;
    let receipt = office.confirm(&slot, &date).await.json();
    let days: Vec<&Value> = list(&receipt["technicianDays"]).iter().map(|day| &day["technicianId"]).collect();
    assert_eq!(days, [&json!(technician)], "{receipt}");
    assert!(list(&receipt["assignments"]).iter().all(|visit| visit["technicianId"] == technician.as_str()));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn confirms_only_what_is_held_for_the_customer() {
    let mut office = Office::new(6, 2, &[]).await;
    office.extend(1);
    let (work, date, tomorrow) = (job("job", 60), office.dates[0].clone(), office.dates[1].clone());
    let unknown = Uuid::new_v4().to_string();
    assert_eq!(office.confirm(&unknown, &date).await.problem(404, "NOT_FOUND", None), "Hold not found");
    let message = office.confirm("%20a", &date).await.problem(400, "INVALID_REQUEST", None);
    assert_eq!(message, "Invalid holdId");
    let message = office.select("%20a").await.problem(400, "INVALID_REQUEST", None);
    assert_eq!(message, "Invalid offerId");
    for answer in [office.select(&unknown).await, office.release(&unknown).await] {
        assert_eq!(answer.problem(404, "NOT_FOUND", None), "Offer not found");
    }

    let set = office.post("offers", &office.search_on(&date, &work)).await.json();
    let (_, state) = office.day(&date).await;
    let slot = holds(&state)[0].0.clone();
    let offer = text(&state["holds"][&slot]["offerId"]).to_owned();
    let refused = async |office: &Office, date: &str, status: u16, error: &str| {
        office.confirm(&slot, date).await.problem(status, error, None)
    };
    let message = refused(&office, &date, 409, "HOLD_UNAVAILABLE").await;
    assert_eq!(message, "Select the offer before confirming its hold");
    assert_eq!(office.select(&offer).await.status, 200);

    // Another client does not see any of it.
    let neighbor = Office {
        host: Host::of(&office.host.base, database().await).await,
        facts: office.facts.clone(),
        dates: office.dates.clone(),
        roads: office.roads.clone(),
    };
    assert_eq!(neighbor.confirm(&slot, &date).await.problem(404, "NOT_FOUND", None), "Hold not found");
    assert_eq!(neighbor.release(&offer).await.problem(404, "NOT_FOUND", None), "Offer not found");

    let message = refused(&office, &tomorrow, 400, "INVALID_REQUEST").await;
    assert_eq!(message, format!("Every technician-day must be on the hold's date {date}"));
    let both = json!({ "requestId": Uuid::new_v4().to_string(), "snapshot": office.facts });
    let message = office.post(&format!("holds/{slot}/confirm"), &both).await.problem(400, "INVALID_REQUEST", None);
    assert_eq!(message, "A confirm snapshot covers one date, the hold's");
    let facts = office.facts.clone();
    office.facts["metroId"] = "lincoln".into();
    let message = refused(&office, &date, 400, "INVALID_REQUEST").await;
    assert_eq!(message, "snapshot.metroId must be the hold's metro omaha");
    office.facts = facts.clone();
    office.facts["appointments"][0]["id"] = "job".into();
    let message = refused(&office, &date, 400, "INVALID_REQUEST").await;
    assert_eq!(message, "job.id job is already an appointment in the snapshot");
    office.facts = facts.clone();
    office.facts["appointments"][0]["sequence"] = 9.into();
    let message = refused(&office, &date, 422, "INCOMPLETE_FACTS").await;
    assert!(message.ends_with("has appointments whose sequence and plannedStart disagree"), "{message}");
    office.facts = facts;

    // None of this has touched the slot.
    assert_eq!((office.day(&date).await.0, office.status(&slot).await), (2, "SELECTED".into()));
    assert_eq!(office.release(&offer).await.status, 200);
    assert_eq!(refused(&office, &date, 409, "HOLD_UNAVAILABLE").await, "The hold is released");
    assert_eq!(office.standing(&set).await.0, "RELEASED");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_slot_is_lost_when_the_host_changes_what_it_depends_on() {
    // The host moves another visit onto the route.
    let mut office = Office::new(6, 2, &[]).await;
    office.stand_still();
    let date = office.dates[0].clone();
    let (slot, technician) = office.book(&job("job", 60), 0).await;
    let facts = office.facts.clone();
    let visits = office.facts["appointments"].as_array_mut().expect("a list");
    let moved = visits.iter_mut().find(|visit| visit["technicianId"] != technician.as_str()).expect("a visit");
    moved["technicianId"] = technician.clone().into();
    for technician in ["tech-0", "tech-1"] {
        office.change_day(technician, |_| {});
    }
    let answer = office.confirm(&slot, &date).await;
    let message = answer.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The hold was lost: the host changed a route it depended on");
    let (version, state) = office.day(&date).await;
    assert_eq!((version, holds(&state).len(), office.status(&slot).await), (3, 0, "LOST".into()));
    assert_eq!(state["technicians"][&technician]["route"], json!(office.order(&technician)));
    let message = office.confirm(&slot, &date).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The hold is lost");

    // The host shortens a shift so much that there is no more room for the slot.
    let mut office = Office { facts, ..Office::new(6, 2, &[]).await };
    let (slot, technician) = office.book(&job("job", 240), 0).await;
    office.change_day(&technician, |day| day["shift"]["end"] = later(text(&day["shift"]["start"]), 270).into());
    let message = office.confirm(&slot, &date).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The hold was lost: the day no longer fits the host's current facts");
    assert_eq!((holds(&office.day(&date).await.1).len(), office.status(&slot).await), (0, "LOST".into()));

    // Somebody else's search finds that out as well.
    let mut office = Office::new(6, 2, &[]).await;
    let (slot, technician) = office.book(&job("job", 240), 0).await;
    office.change_day(&technician, |day| day["shift"]["end"] = later(text(&day["shift"]["start"]), 270).into());
    let set = office.offers(&job("next", 30)).await;
    assert_eq!(list(&set["skippedTechnicianDays"]).len(), 0, "{set}");
    let (_, state) = office.day(&date).await;
    assert!(holds(&state).iter().all(|(_, hold)| hold["offerSetId"] == set["offerSetId"]), "{state}");
    assert_eq!((office.status(&slot).await, holds(&state).len()), ("LOST".into(), 4));

    // The search also finds out that the host has other visits.
    let mut office = Office { facts: office.facts.clone(), ..Office::new(6, 2, &[]).await };
    office.facts["technicianDays"][0]["shift"] = office.facts["technicianDays"][1]["shift"].clone();
    let (slot, technician) = office.book(&job("job", 60), 0).await;
    office.facts["appointments"]
        .as_array_mut()
        .expect("a list")
        .retain(|visit| visit["technicianId"] != technician.as_str());
    office.change_day(&technician, |_| {});
    let set = office.offers(&job("next", 60)).await;
    let (_, state) = office.day(&date).await;
    assert!(holds(&state).iter().all(|(_, hold)| hold["offerSetId"] == set["offerSetId"]), "{state}");
    assert_eq!(office.status(&slot).await, "LOST");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_slot_is_held_for_a_while() {
    let office = Office::new(6, 2, &[]).await;
    let date = &office.dates[0];
    let first = office.offers(&job("first", 60)).await;
    let (slot, _) = office.book(&job("job", 60), 0).await;
    assert_eq!(holds(&office.day(date).await.1).len(), 5);
    office.wait_for_the_end().await;
    let message = office.select(text(&first["offers"][0]["offerId"])).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The hold expired");
    let message = office.confirm(&slot, date).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "The hold expired");
    let next = office.offers(&job("next", 60)).await;
    let (_, state) = office.day(date).await;
    assert_eq!(holds(&state).len(), 4, "only the new ones are held");
    assert!(holds(&state).iter().all(|(_, hold)| hold["offerSetId"] == next["offerSetId"]));
    // The clock says enough about those whose time is over.
    assert_eq!((office.status(&slot).await, office.standing(&first).await.0), ("SELECTED".into(), "ACTIVE".into()));
    // A search on another date leaves this one alone: the slots of its job are gone already.
    let version = office.day(date).await.0;
    let mut elsewhere = office.search(&job("first", 60));
    let tomorrow = later(&format!("{date}T00:00:00Z"), 1440)[..10].to_owned();
    elsewhere["horizon"] = json!({ "firstDate": tomorrow, "lastDate": tomorrow });
    elsewhere["snapshot"]["technicianDays"] = json!([]);
    elsewhere["snapshot"]["appointments"] = json!([]);
    assert_eq!(office.post("offers", &elsewhere).await.status, 201);
    assert_eq!((office.day(date).await.0, office.standing(&first).await.0), (version, "SUPERSEDED".into()));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn the_receipt_says_which_visits_were_moved() {
    let office = Office::new(6, 2, &[]).await;
    let date = &office.dates[0];
    let (slot, technician) = office.book(&job("job", 470), 0).await;
    let (_, before) = office.day(date).await;
    let receipt = office.confirm(&slot, date).await.json();
    let days: Vec<&str> = list(&receipt["technicianDays"]).iter().map(|day| text(&day["technicianId"])).collect();
    assert_eq!(days, ["tech-0", "tech-1"]);
    let (_, state) = office.day(date).await;
    for who in days {
        let own = list(&receipt["assignments"]).iter().filter(|visit| visit["technicianId"] == who);
        let own: Vec<&str> = own.map(|visit| text(&visit["appointmentId"])).collect();
        assert_eq!(own.contains(&"job"), who == technician);
        let before = office.order(who);
        assert!(own.len() != before.len() || own.contains(&"job"), "{own:?} instead of {before:?}");
        let known = &state["technicians"][who];
        assert_eq!((&known["expected"], &known["unwritten"]["before"]), (&json!(own), &json!(before)));
        let sequence = list(&receipt["assignments"]).iter().filter(|visit| visit["technicianId"] == who);
        assert!(sequence.map(|visit| visit["sequence"].as_u64()).eq((0..own.len() as u64).map(Some)));
    }
    assert_eq!(list(&receipt["assignments"]).len(), 7);
    let own = list(&receipt["assignments"]).iter().find(|visit| visit["appointmentId"] == "job").expect("the job");
    assert_eq!(own["plannedStart"], before["holds"][&slot]["plannedStart"], "nothing has changed since the search");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn the_host_goes_on_when_it_cannot_write_a_receipt() {
    let mut office = Office::new(6, 2, &[]).await;
    let date = office.dates[0].clone();
    let set = office.offers(&job("job", 470)).await;
    let offer = text(&set["offers"][0]["offerId"]);
    let slot = text(&office.select(offer).await.json()["holdId"]).to_owned();
    let receipt = office.confirm(&slot, &date).await;
    assert_eq!(list(&receipt.json()["technicianDays"]).len(), 2);
    let (version, _) = office.day(&date).await;

    // Somebody else changes one of its technician-days. The host then writes nothing, so the other one stays as it was.
    office.change_day("tech-0", |_| {});
    let next = job("next", 30);
    let refused = office.post("offers", &office.search(&next)).await;
    refused.problem(409, "STALE", None);
    let unchanged = &office.facts["technicianDays"][1];
    let known = ["technicianId", "serviceDate", "lastModified"].map(|name| (name, unchanged[name].clone()));
    assert_eq!(refused.json()["changed"], json!([Value::from_iter(known)]), "it has nothing newer");

    // It gives the offer back, and its routes count again as they are.
    for _ in 0..2 {
        let answer = office.release(offer).await;
        assert_eq!((answer.status, answer.json()), (200, json!({ "released": true })));
        assert_eq!(office.day(&date).await.0, version + 1);
    }
    assert_eq!(office.standing(&set).await.0, "CONFIRMED");
    assert_eq!(office.confirm(&slot, &date).await.body, receipt.body, "the receipt is kept");
    assert_eq!(list(&office.offers(&next).await["offers"]).len(), 4);
    let (_, state) = office.day(&date).await;
    for technician in ["tech-0", "tech-1"] {
        assert_eq!(state["technicians"][technician]["expected"], json!(office.order(technician)));
    }
    assert_eq!(office.offers(&job("job", 470)).await["searchComplete"], true, "the job can be booked again");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn an_offer_given_back_late_leaves_other_receipts_alone() {
    let mut office = Office::new(3, 1, &[]).await;
    office.extend(1);
    office.stand_still();
    let dates = office.dates.clone();
    let (work, next, last) = (job("job", 30), job("next", 30), job("last", 30));
    let waits = async |office: &Office, date: &str| {
        let (_, state) = office.day(date).await;
        !state["technicians"]["tech-0"]["unwritten"].is_null()
    };

    // Both dates have the same version for the host, and it has to write a receipt for each. The windows are so long that
    // none of the dates has room for all offers.
    let mut search = office.search(&work);
    search["windowHours"] = 8.into();
    let set = office.post("offers", &search).await.json();
    let on = |date: &String| list(&set["offers"]).iter().find(|offer| offer["serviceDate"] == date.as_str());
    let (offer, _) = (on(&dates[0]).expect("an offer"), on(&dates[1]).expect("an offer on the other date"));
    let slot = text(&office.select(text(&offer["offerId"])).await.json()["holdId"]).to_owned();
    let other = office.post("offers", &office.search_on(&dates[1], &next)).await.json();
    let other = text(&office.select(text(&other["offers"][0]["offerId"])).await.json()["holdId"]).to_owned();
    assert_eq!(office.confirm(&other, &dates[1]).await.status, 200);
    let receipt = office.confirm(&slot, &dates[0]).await.json();
    assert_eq!((waits(&office, &dates[0]).await, waits(&office, &dates[1]).await), (true, true));
    office.release(text(&offer["offerId"])).await;
    assert_eq!((waits(&office, &dates[0]).await, waits(&office, &dates[1]).await), (false, true));

    // It writes the first one after all, and gets another one for the same technician-day.
    office.write(&receipt, &work, &offer["window"]);
    let more = office.post("offers", &office.search_on(&dates[0], &last)).await.json();
    let more = text(&office.select(text(&more["offers"][0]["offerId"])).await.json()["holdId"]).to_owned();
    assert_eq!(office.confirm(&more, &dates[0]).await.status, 200);
    office.release(text(&offer["offerId"])).await;
    assert!(waits(&office, &dates[0]).await, "this is about the receipt from before");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn the_receipt_says_which_visits_start_at_another_time() {
    let mut office = Office::new(6, 2, &[]).await;
    office.stand_still();
    let (date, work) = (office.dates[0].clone(), job("job", 60));
    let (slot, _) = office.book(&work, 0).await;
    let window = office.day(&date).await.1["holds"][&slot].clone();
    let receipt = office.confirm(&slot, &date).await.json();
    office.write(&receipt, &work, &json!({ "start": window["windowStart"], "end": window["windowEnd"] }));

    // The host has the last visit of somebody else a minute later than the scheduler.
    let (slot, technician) = office.book(&job("next", 30), 0).await;
    let other = if technician == "tech-0" { "tech-1" } else { "tech-0" };
    let last = (*office.order(other).last().expect("a visit")).to_owned();
    let visits = office.facts["appointments"].as_array_mut().expect("a list");
    let visit = visits.iter_mut().find(|visit| visit["id"] == last.as_str()).expect("the visit");
    let start = visit["plannedStart"].clone();
    visit["plannedStart"] = later(text(&start), 1).into();
    office.change_day(other, |_| {});
    let receipt = office.confirm(&slot, &date).await.json();
    let days: Vec<&str> = list(&receipt["technicianDays"]).iter().map(|day| text(&day["technicianId"])).collect();
    assert_eq!(days, ["tech-0", "tech-1"]);
    let told = list(&receipt["assignments"]).iter().find(|visit| visit["appointmentId"] == last.as_str());
    assert_eq!(told.expect("the visit")["plannedStart"], start);
    // It has the same visits as before, so the scheduler does not wait for the host to write them.
    assert_eq!(office.day(&date).await.1["technicians"][other]["unwritten"], Value::Null);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_request_keeps_its_answer() {
    let office = Office::new(6, 2, &[]).await;
    office.offers(&job("job", 60)).await;
    let (_, state) = office.day(&office.dates[0]).await;
    let held = holds(&state);
    let [slot, other] = [0, 1].map(|number| format!("holds/{}/confirm", held[number].0));
    let confirm = json!({ "requestId": Uuid::new_v4().to_string(), "snapshot": office.facts });
    let refused = office.post(&slot, &confirm).await;
    assert_eq!(refused.problem(409, "HOLD_UNAVAILABLE", None), "Select the offer before confirming its hold");
    let [offer, next] = [0, 1].map(|number| format!("offers/{}/select", text(&held[number].1["offerId"])));
    let select = json!({ "requestId": Uuid::new_v4().to_string() });
    let chosen = office.post(&offer, &select).await;
    assert_eq!(chosen.status, 200, "{chosen:?}");
    assert_eq!(office.post(&offer, &select).await.body, chosen.body);
    // Now it would go better, but the host may already have acted on the answer.
    assert_eq!(office.post(&slot, &confirm).await.body, refused.body);
    for (path, request) in [(&other, &confirm), (&next, &select)] {
        let message = office.post(path, request).await.problem(400, "INVALID_REQUEST", None);
        assert_eq!(message, "requestId was already used with a different request");
    }
    assert_eq!(office.confirm(held[0].0, &office.dates[0]).await.status, 200);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_choice_waits_for_whoever_writes_its_date() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let replica = Replica::new("patient", &roads, &[]).await;
    let office = Office::of(replica.client(&replica.host.base).await, roads, 6, 2);
    let set = office.offers(&job("job", 60)).await;
    let database = &replica.host.database;
    database.batch_execute("BEGIN; UPDATE api_booking_day SET version = version + 1").await.expect("a change");
    let end = async {
        replica.waits().await;
        database.batch_execute("COMMIT").await.expect("the change");
    };
    let (answer, ()) = tokio::join!(office.select(text(&set["offers"][0]["offerId"])), end);
    assert_eq!(answer.status, 200, "{answer:?}");
    let (version, state) = office.day(&office.dates[0]).await;
    assert_eq!((version, holds(&state).len()), (3, 1));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_slot_can_be_lost_without_the_others() {
    let mut office = Office::new(6, 2, &[]).await;
    office.extend(1);
    office.stand_still();
    let dates = office.dates.clone();
    let set = office.offers(&job("job", 120)).await;
    let (first, second) = (office.day(&dates[0]).await.1, office.day(&dates[1]).await.1);
    let (theirs, others) = (holds(&first), holds(&second));
    assert_eq!((theirs.len(), others.len()), (3, 1), "{set}");
    // The host has other visits on the first date now, as the search for another job finds out.
    office.facts["appointments"] = json!([]);
    for technician in ["tech-0", "tech-1"] {
        office.change_day(technician, |_| {});
    }
    office.offers(&job("next", 60)).await;
    for (slot, hold) in theirs {
        assert_eq!(office.status(slot).await, "LOST");
        let message = office.select(text(&hold["offerId"])).await.problem(409, "HOLD_UNAVAILABLE", None);
        assert_eq!(message, "The hold is lost");
    }
    assert_eq!(office.standing(&set).await.0, "ACTIVE");
    let (slot, hold) = others[0];
    let answer = office.select(text(&hold["offerId"])).await;
    assert_eq!((answer.status, &answer.json()["holdId"]), (200, &json!(slot)));
    assert_eq!(office.standing(&set).await.1, ["LOST", "LOST", "LOST", "SELECTED"]);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn confirms_with_the_facts_of_today() {
    let mut office = Office::new(6, 2, &[]).await;
    let date = office.dates[0].clone();
    let (slot, technician) = office.book(&job("job", 60), 0).await;
    // Somebody has used newer facts since.
    let old = office.facts.clone();
    office.change_day(&technician, |_| {});
    let next = office.offers(&job("next", 60)).await;
    let new = std::mem::replace(&mut office.facts, old);
    let answer = office.confirm(&slot, &date).await;
    let message = answer.problem(409, "STALE", None);
    assert!(message.starts_with("The snapshot is older than one already used for these technician-days"), "{message}");
    // The host learns which version it should have.
    let days = list(&new["technicianDays"]);
    let used = days.iter().find(|day| day["technicianId"] == technician.as_str()).expect("the technician-day");
    let version = ["technicianId", "serviceDate", "lastModified"].map(|name| (name.to_owned(), used[name].clone()));
    assert_eq!(answer.json()["changed"], json!([Value::Object(version.into_iter().collect())]));
    assert_eq!(office.status(&slot).await, "SELECTED");
    office.facts = new;

    // It takes no longer than a booking may, and nothing has happened then.
    office.change_day(&technician, |day| day["start"]["lat"] = 41.205.into());
    office.facts["policy"]["bookingDeadlineMs"] = 1000.into();
    let before = office.day(&date).await;
    office.roads.hold(true);
    let message = office.confirm(&slot, &date).await.problem(503, "CALCULATION_UNAVAILABLE", None);
    assert_eq!(message, "The confirm did not finish before its deadline");
    assert_eq!((office.day(&date).await, office.status(&slot).await), (before, "SELECTED".into()));
    office.roads.hold(false);
    office.facts["policy"]["bookingDeadlineMs"] = 5000.into();
    let receipt = office.confirm(&slot, &date).await;
    assert_eq!(receipt.status, 200, "{receipt:?}");
    // The slots of others stay, and the receipt has none of them.
    let (_, state) = office.day(&date).await;
    let held = holds(&state);
    assert!(held.len() == 4 && held.iter().all(|(_, hold)| hold["offerSetId"] == next["offerSetId"]), "{state}");
    assert!(held.iter().all(|(slot, _)| !receipt.body.contains(*slot)), "{receipt:?}");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_slot_cannot_be_confirmed_that_is_no_longer_on_a_route() {
    let mut office = Office::new(6, 2, &[]).await;
    let date = office.dates[0].clone();
    let first = office.offers(&job("first", 60)).await;
    let (slot, _) = office.book(&job("job", 60), 0).await;
    let state = office.day(&date).await.1.to_string();
    office.change(r#"UPDATE api_booking_day SET version = 0, "stateJson" = NULL WHERE "tenantId" = $1"#).await;
    for answer in [office.select(text(&first["offers"][0]["offerId"])).await, office.confirm(&slot, &date).await] {
        assert_eq!(answer.problem(409, "HOLD_UNAVAILABLE", None), "The hold no longer stands");
    }
    let restore = r#"UPDATE api_booking_day SET version = 9, "stateJson" = $2::text::jsonb WHERE "tenantId" = $1"#;
    office.host.database.execute(restore, &[&office.host.tenant, &state]).await.expect("the store");
    assert_eq!(office.select(text(&first["offers"][0]["offerId"])).await.status, 200);

    // The day of the slot has come.
    office.change(r#"UPDATE api_booking_offer SET "serviceDate" = '2026-10-12' WHERE "tenantId" = $1"#).await;
    office.facts["technicianDays"] = json!([]);
    office.facts["appointments"] = json!([]);
    let message = office.confirm(&slot, &date).await.problem(409, "HOLD_UNAVAILABLE", None);
    assert_eq!(message, "Routes for 2026-10-12 are frozen from 6 a.m. local time");
}
