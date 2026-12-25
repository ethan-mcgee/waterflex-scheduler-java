//! Calls about routes that a host already has.

use crate::host::{Answer, Host, Roads, request, small, until};
use axum::http::Method;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

/// A host with a metro on roads of its own.
async fn host(settings: &[(&str, &str)]) -> (Host, Arc<Roads>) {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let metros = format!("omaha={}", roads.serve().await);
    let settings: Vec<_> = settings.iter().copied().chain([("ROUTING_METRO_URLS", metros.as_str())]).collect();
    (Host::start(&settings).await, roads)
}

impl Host {
    async fn ask(&self, call: &str, request: &Value) -> Answer {
        let path = format!("/api/v1/routes/{call}");
        self.call(Method::POST, &path, Some(&self.token), request.to_string()).await
    }

    /// The answer to a request that is in order.
    async fn told(&self, call: &str, request: &Value) -> Value {
        let answer = self.ask(call, request).await;
        assert_eq!(answer.status, 200, "{answer:?}");
        answer.json()
    }
}

/// The same day as a request that nothing is kept of, so it has no ID.
fn day(mut request: Value) -> Value {
    request.as_object_mut().expect("an object").remove("requestId");
    request
}

/// The same facts with a job that looks for a place among them.
fn job(day: &Value, location: Value) -> Value {
    let job = json!({ "id": "job", "serviceId": "service", "durationMinutes": 30, "location": location });
    json!({ "snapshot": day["snapshot"], "job": job, "windowMinutes": 120, "startStepMinutes": 60, "routes": true })
}

fn list(value: &Value) -> &[Value] {
    value.as_array().unwrap_or_else(|| panic!("{value} is no list"))
}

/// Plans each visit of the day at the start that it has in these routes.
fn keep(day: &mut Value, routes: &Value) {
    let stops = list(routes).iter().flat_map(|route| list(&route["stops"]));
    for visit in day["snapshot"]["appointments"].as_array_mut().expect("visits") {
        let stop = stops.clone().find(|stop| stop["appointmentId"] == visit["id"]).expect("a stop");
        visit["plannedStart"] = stop["plannedStart"].clone();
    }
    day["keepPlannedStarts"] = true.into();
}

#[tokio::test]
#[ignore = "needs a database"]
async fn times_routes_in_the_order_they_have() {
    let (host, roads) = host(&[]).await;
    let mut request = day(small("omaha"));
    let timed = host.told("evaluate", &request).await;
    let order = |route: &Value| list(&route["stops"]).iter().map(|stop| stop["appointmentId"].clone()).collect();
    let orders: Vec<Vec<Value>> = list(&timed["routes"]).iter().map(order).collect();
    assert_eq!(json!(orders), json!([["visit-0", "visit-1", "visit-4", "visit-5"], ["visit-2", "visit-3"]]));
    assert_eq!((&timed["feasible"], &timed["skippedTechnicianDays"]), (&json!(true), &json!([])));
    assert_eq!(timed.get("unheldTechnicianDays"), None);
    // From home to each visit and back, and from each visit to the next.
    assert_eq!(roads.asked(), (2 * 4 + 3) + (2 * 2 + 1));

    keep(&mut request, &timed["routes"]);
    let mut kept = timed.clone();
    kept["unheldTechnicianDays"] = json!([]);
    assert_eq!(host.told("evaluate", &request).await, kept, "a day that was just timed holds at its own times");
    request["snapshot"]["appointments"][2]["plannedStart"] =
        request["snapshot"]["appointments"][2]["window"]["end"].clone();
    let kept = host.told("evaluate", &request).await;
    let unheld =
        json!({ "technicianId": "tech-1", "serviceDate": request["serviceDate"], "reason": "PLANNED_STARTS_NOT_KEPT" });
    assert_eq!((&kept["feasible"], &kept["unheldTechnicianDays"]), (&json!(false), &json!([unheld])));
    assert_eq!(kept["routes"], json!([timed["routes"][0]]));
    assert_eq!(roads.asked(), 16, "the store has them all");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn draws_routes_on_the_map() {
    let map = format!("map-{}", Uuid::new_v4());
    let (one, two, other) = (Roads::new(&map), Roads::new(&map), Roads::new("another map"));
    let (first, second, third) = (one.serve().await, two.serve().await, other.serve().await);
    let metros = format!("omaha={first}|{second},ames={first}|{third}");
    let host = Host::start(&[("ROUTING_METRO_URLS", &metros)]).await;
    let mut request = day(request("omaha", 70, 1, json!({})));
    let snapshot = &mut request["snapshot"];
    // Three visits before an hour off and the others after it.
    let (off, clock) = (&mut snapshot["technicianDays"][0], |time: &Value, hour: &str| {
        let time = time.as_str().expect("an instant");
        json!(format!("{}{hour}{}", &time[..11], &time[13..]))
    });
    let start = off["shift"]["start"].clone();
    off["absences"] = json!([{ "start": clock(&start, "15"), "end": clock(&start, "16") }]);
    let home = off["start"].clone();
    for (index, visit) in snapshot["appointments"].as_array_mut().expect("visits").iter_mut().enumerate() {
        visit["plannedStart"] = clock(&start, if index < 3 { "14" } else { "16" });
    }
    let drawing = host.told("geometry", &request).await;
    assert_eq!((&drawing["routingIdentity"], &drawing["skippedTechnicianDays"]), (&json!(map), &json!([])));
    let route = &drawing["routes"][0];
    let visits = list(&request["snapshot"]["appointments"]);
    let stops = visits.iter().map(|visit| {
        let (id, sequence, place) = (&visit["id"], &visit["sequence"], &visit["location"]);
        json!({ "appointmentId": id, "sequence": sequence, "lat": place["lat"], "lng": place["lng"], "source": "HOST" })
    });
    assert_eq!(list(&route["stops"]), stops.collect::<Vec<_>>());
    let legs = list(&route["legs"]);
    let numbers: Vec<_> = legs.iter().map(|leg| (leg["segment"].as_i64(), leg["legIndex"].as_i64())).collect();
    let wanted = (0..4).map(|leg| (Some(0), Some(leg))).chain((0..68).map(|leg| (Some(1), Some(leg))));
    assert_eq!(numbers, wanted.collect::<Vec<_>>());
    // Each leg begins where the one before it ends, and a stretch begins and ends at home.
    let near = |degrees: &Value| (degrees.as_f64().expect("degrees") * 1e5).round() / 1e5;
    let position = |place: &Value| json!([near(&place["lng"]), near(&place["lat"])]);
    let places = |visits: &[Value]| visits.iter().map(|visit| position(&visit["location"])).collect::<Vec<_>>();
    let home = [position(&home)];
    let paths = [&home[..], &places(&visits[..3]), &home].concat();
    let paths = [paths, [&home[..], &places(&visits[3..]), &home].concat()];
    let lines = paths.iter().flat_map(|path| path.windows(2)).map(|ends| json!(ends));
    assert_eq!(legs.iter().map(|leg| leg["coordinates"].clone()).collect::<Vec<_>>(), lines.collect::<Vec<_>>());
    assert_eq!(one.drawn() + two.drawn(), 1 + 2, "at most 65 points at once");

    // Whoever has another map cannot draw on this one.
    request["snapshot"]["metroId"] = "ames".into();
    for _ in 0..2 {
        assert_eq!(host.told("geometry", &request).await["routes"], drawing["routes"]);
    }
    assert_eq!(other.drawn(), 0);

    request["snapshot"]["metroId"] = "omaha".into();
    request["snapshot"]["appointments"][5]["location"]["lat"] = 42.5.into();
    let message = host.ask("geometry", &request).await.problem(422, "INCOMPLETE_FACTS", None);
    let date = request["serviceDate"].as_str().expect("a date");
    assert_eq!(message, format!("No road connects the places of tech-0 on {date}; check where they are"));
    let health = host.call(Method::GET, "/health", None, "").await.json();
    let both = json!({ "status": "up", "detail": format!("{map} (2 of 2 replicas)") });
    assert_eq!(health["components"]["routing:omaha"], both, "it was not the replicas' fault");
    request["snapshot"]["appointments"][5]["plannedStart"] = clock(&start, "15");
    let message = host.ask("geometry", &request).await.problem(422, "INCOMPLETE_FACTS", None);
    assert_eq!(message, "Appointment visit-5 starts during an absence of tech-0");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn finds_places_for_a_job_that_hold_when_they_are_taken() {
    let (host, roads) = host(&[]).await;
    let request = day(small("omaha"));
    let asked = job(&request, json!({ "lat": 41.23, "lng": -96.05 }));
    let places = host.told("insertions", &asked).await;
    assert_eq!((&places["routingIdentity"], &places["skippedTechnicianDays"]), (&json!(roads.map()), &json!([])));
    // As for timing the routes, and from everywhere to the job and back.
    assert_eq!(roads.asked(), 16 + 2 * (4 + 1) + 2 * (2 + 1));
    let days = list(&places["technicianDays"]);
    assert_eq!(days.iter().map(|day| list(&day["gaps"]).len()).collect::<Vec<_>>(), [5, 3]);
    let mut taken = 0;
    for day in days {
        for start in list(&day["gaps"]).iter().flat_map(|gap| list(&gap["starts"])) {
            let own = |facts: &Value| {
                let facts = list(facts).iter().filter(|fact| fact["technicianId"] == day["technicianId"]);
                facts.cloned().collect::<Vec<_>>()
            };
            let snapshot = &request["snapshot"];
            let mut visits = own(&snapshot["appointments"]);
            let mut visit = visits[0].clone();
            for (name, value) in asked["job"].as_object().expect("an object") {
                visit[name] = value.clone();
            }
            visit["window"] = start["window"].clone();
            visits.push(visit);
            let sequence =
                |visit: &Value| list(&start["stops"]).iter().position(|stop| stop["appointmentId"] == visit["id"]);
            for visit in &mut visits {
                visit["sequence"] = sequence(visit).into();
            }
            let mut changed = request.clone();
            changed["snapshot"]["technicianDays"] = own(&snapshot["technicianDays"]).into();
            changed["snapshot"]["appointments"] = visits.into();
            keep(&mut changed, &json!([{ "stops": start["stops"] }]));
            let kept = host.told("evaluate", &changed).await;
            assert_eq!(kept["feasible"], true, "{start}");
            assert_eq!(
                (&kept["costCents"], &kept["routes"][0]["stops"]),
                (&start["timed"]["costCents"], &start["stops"])
            );
            taken += 1;
        }
    }
    assert!(taken > 20, "{taken} starts");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn finds_places_soon_or_not_at_all() {
    let (host, roads) = host(&[("SCHEDULER_INSERTIONS_CONCURRENT_LIMIT", "1")]).await;
    let host = Arc::new(host);
    let request = job(&day(small("omaha")), json!({ "lat": 41.23, "lng": -96.05 }));
    // This looks for its metro once it has its turn, and so it never waits.
    let mut lost = request.clone();
    lost["snapshot"]["metroId"] = "lincoln".into();
    let full = async || host.ask("insertions", &lost).await.status == 429;
    assert!(!full().await);
    roads.hold(true);
    let running = tokio::spawn({
        let (host, request) = (host.clone(), request.clone());
        async move { host.ask("insertions", &request).await }
    });
    until(full).await;
    let message = host.ask("insertions", &request).await.problem(429, "BUSY", Some("1"));
    assert_eq!(message, "Route insertion capacity exhausted");
    let message = running.await.expect("no panic").problem(503, "CALCULATION_UNAVAILABLE", None);
    assert_eq!(message, "The calculation deadline passed");
    assert!(!full().await);
    roads.hold(false);
    assert_eq!(host.ask("insertions", &request).await.status, 200);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn tells_why_it_knows_nothing_of_a_route() {
    let (host, roads) = host(&[]).await;
    let (day, here) = (day(small("omaha")), json!({ "lat": 41.23, "lng": -96.05 }));
    let address = json!({ "address": { "line1": "7 Main St", "city": "Omaha", "state": "NE", "postalCode": "68130" } });
    let message = host.ask("insertions", &job(&day, address.clone())).await.problem(422, "INCOMPLETE_FACTS", None);
    assert_eq!(message, "No coordinates and no certain address match for job.location; send coordinates");
    for (call, request) in [("evaluate", day.clone()), ("geometry", day.clone()), ("insertions", job(&day, here))] {
        let mut wrong = request.clone();
        wrong["requestId"] = Uuid::new_v4().to_string().into();
        let message = host.ask(call, &wrong).await.problem(400, "INVALID_REQUEST", None);
        assert_eq!(message, "Unknown field \"requestId\"", "nothing is kept of {call}");
        let mut wrong = request.clone();
        wrong["snapshot"]["metroId"] = "lincoln".into();
        let message = host.ask(call, &wrong).await.problem(422, "INCOMPLETE_FACTS", None);
        assert_eq!(message, "No routing service is configured for metro lincoln");
        roads.turn(false);
        let message = host.ask(call, &request).await.problem(503, "ROUTING_UNAVAILABLE", None);
        assert_eq!(message, "Road routing unavailable");
        roads.turn(true);
        let mut partial = request.clone();
        partial["snapshot"]["technicianDays"][0]["start"] = address.clone();
        let answer = host.told(call, &partial).await;
        assert_eq!(answer["skippedTechnicianDays"][0]["technicianId"], "tech-0", "{call}");
        let days = answer.get("routes").unwrap_or(&answer["technicianDays"]);
        assert_eq!(list(days).iter().map(|day| &day["technicianId"]).collect::<Vec<_>>(), ["tech-1"], "{call}");
    }
}
