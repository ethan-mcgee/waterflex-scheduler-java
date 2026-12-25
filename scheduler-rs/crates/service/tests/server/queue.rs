//! Requests that the host does not wait for, and cancelling.

use crate::common::serve;
use crate::host::{Host, Roads, connect, endless, owner, renamed, request, small, until};
use crate::replica::{Replica, id, path, queue};
use axum::http::Method;
use axum::http::header::{CONTENT_LENGTH, LOCATION, RETRY_AFTER};
use serde_json::{Value, json};
use service::api::management;
use service::scheduler::Stage;
use std::time::Duration;
use tokio::time::{Instant, sleep, timeout};
use uuid::Uuid;

const CANCELLED: &str =
    "The request was cancelled; nothing was stored, and retrying it with the same requestId runs it again";
const RUNNING: &str = "A request with this requestId is still running";

#[tokio::test]
#[ignore = "needs a database"]
async fn answers_later_what_the_host_does_not_wait_for() {
    let roads = Roads::new("map");
    // The workers do not look on their own in the time of this test.
    let replica = Replica::new("later", &roads, &[("SCHEDULER_DAILY_QUEUE_POLL_MS", "60000")]).await;
    let request = small("omaha");
    let queued = replica.queue(&request).await;
    let headers = [queued.header(RETRY_AFTER), queued.header(LOCATION), queued.header("preference-applied")];
    assert_eq!((queued.status, headers), (202, [Some("3"), Some(path(&request).as_str()), Some("respond-async")]));
    let waits = queued.json();
    let when = waits["queuedAt"].as_str().expect("a time").to_owned();
    let wanted =
        json!({ "requestId": id(&request), "operation": "DAILY_PROPOSAL", "state": "QUEUED", "queuedAt": when });
    assert_eq!(waits, wanted);
    let lease = r#"SELECT extract(epoch FROM "leaseExpiresAt" - clock_timestamp())::float8 FROM api_request"#;
    let lease: f64 = replica.host.database.query_one(lease, &[]).await.expect("the claim").get(0);
    assert!((960.0..=970.0).contains(&lease), "a quarter of an hour, the search and a minute, not {lease} s");

    // Sent again it is still the same request, and it has one answer only.
    let again = replica.queue(&request).await;
    assert_eq!((again.status, again.json()), (202, waits.clone()));
    let asked = replica.ask(&request).await;
    assert_eq!((asked.status, asked.header(RETRY_AFTER), asked.json()), (200, Some("3"), waits));
    assert_eq!(asked.header(LOCATION), None);
    assert_eq!(replica.host.daily(&request).await.problem(429, "BUSY", Some("1")), RUNNING);
    let mut other = request.clone();
    other["snapshot"]["rates"]["regularHourly"] = "21".into();
    let message = "requestId was already used with a different request";
    assert_eq!(replica.queue(&other).await.problem(400, "INVALID_REQUEST", None), message);

    let work = replica.work();
    let (status, proposal, wait) = replica.end(&request).await;
    assert_eq!((status, &proposal["decision"], wait), (json!(201), &json!("IMPROVED"), Value::Null));
    let ended = replica.ask(&request).await;
    let (status, started) = (ended.json(), ended.json()["startedAt"].as_str().expect("a time").to_owned());
    assert_eq!((ended.status, ended.header(RETRY_AFTER), &status["queuedAt"]), (200, None, &json!(when)));
    let time = |text: &str| text.parse::<jiff::Timestamp>().expect("a time");
    assert!(time(&when) < time(&started), "{status}");
    let answers = [replica.queue(&request).await, replica.host.daily(&request).await];
    for answer in answers {
        let headers = [answer.header(RETRY_AFTER), answer.header(LOCATION), answer.header("preference-applied")];
        assert_eq!((answer.status, answer.json(), headers), (201, proposal.clone(), [None; 3]));
    }

    // It was worked out from the same facts as if the host had waited.
    let called = replica.host.daily(&renamed(&request)).await.json();
    assert_eq!((&called["inputRevision"], &called["routes"]), (&proposal["inputRevision"], &proposal["routes"]));

    // A repair as well, for which the workers wait already.
    let snapshot = &request["snapshot"];
    let window = &snapshot["technicianDays"][0]["shift"];
    let absence = json!({ "technicianId": "tech-0", "serviceDate": request["serviceDate"], "window": window });
    let repair = json!({ "requestId": Uuid::new_v4().to_string(), "absence": absence, "snapshot": snapshot });
    let queued = replica.queue(&repair).await;
    assert!([201, 202].contains(&queued.status), "{queued:?}");
    let (status, proposal, _) = replica.end(&repair).await;
    assert_eq!((status, &proposal["reason"]), (json!(201), &json!("Repair feasible")));
    assert_eq!(replica.ask(&repair).await.json()["operation"], "REPAIR_PROPOSAL");
    assert_eq!(replica.number("scheduler_daily_queue_started_total"), Some(2.0));

    // A worker that waits ends at once.
    replica.scheduler.enter(Stage::Draining);
    timeout(Duration::from_secs(10), work).await.expect("no wait for the next look").expect("no panic");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn a_booking_replica_leaves_the_queue_to_others() {
    let roads = Roads::new("map");
    let replica = Replica::new("roles", &roads, &[("SCHEDULER_ROLE", "daily")]).await;
    let booking = replica.another(&[("SCHEDULER_ROLE", "booking")]).await;
    timeout(Duration::from_secs(10), booking.work()).await.expect("no worker").expect("no panic");
    // It answers every call nevertheless, whether the host waits for the answer or not.
    assert_eq!(booking.host.daily(&small("omaha")).await.status, 201);
    let request = small("omaha");
    assert_eq!(booking.queue(&request).await.status, 202);
    assert_eq!(booking.ask(&request).await.json()["state"], "QUEUED");
    replica.work();
    assert_eq!(booking.end(&request).await.0, 201);
    for (role, of) in [("daily", &replica), ("booking", &booking)] {
        assert_eq!(of.host.call(Method::GET, "/health", None, "").await.json()["role"], role);
        assert_eq!(of.number(&format!(r#"scheduler_replica_info{{role="{role}"}}"#)), Some(1.0));
        let started = if role == "daily" { 1.0 } else { 0.0 };
        assert_eq!(of.number("scheduler_daily_queue_started_total"), Some(started));
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn tells_a_client_about_its_own_requests_only() {
    let roads = Roads::new("map");
    let replica = Replica::new("own", &roads, &[]).await;
    let neighbor = Host::of(&replica.host.base, connect(owner().dbname(&replica.name)).await).await;
    let request = small("omaha");
    assert_eq!(replica.queue(&request).await.status, 202);
    let unknown = "No daily or repair proposal request with this requestId";
    let idle = "No calculation with this requestId is queued or in progress";
    let ask = async |method, path: &str| neighbor.call(method, path, Some(&neighbor.token), "").await;
    for path in [path(&request), path(&renamed(&request))] {
        assert_eq!(ask(Method::GET, &path).await.problem(404, "NOT_FOUND", None), unknown);
        assert_eq!(ask(Method::DELETE, &path).await.problem(404, "NOT_FOUND", None), idle);
    }
    let upper = path(&request).to_uppercase().replace("/API/V1/REQUESTS", "/api/v1/requests");
    for path in [upper.as_str(), "/api/v1/requests/1", "/api/v1/requests/%FF"] {
        for method in [Method::GET, Method::DELETE] {
            let message = ask(method, path).await.problem(400, "INVALID_REQUEST", None);
            assert_eq!(message, "requestId must be a lowercase canonical UUID", "{path}");
        }
    }
    let message = ask(Method::POST, "/api/v1/requests/1").await.problem(405, "INVALID_REQUEST", None);
    assert_eq!(message, "POST is not allowed on /api/v1/requests/1; use DELETE or GET");
    assert_eq!(replica.ask(&request).await.json()["state"], "QUEUED");

    // Two clients may use the same ID. An ID that the client used for something else is none that it can ask about.
    assert_eq!(neighbor.daily(&request).await.status, 201);
    let ended = ask(Method::GET, &path(&request)).await.json();
    let wanted = json!({ "requestId": id(&request), "operation": "DAILY_PROPOSAL", "state": "COMPLETED", "result": ended["result"] });
    assert_eq!((&ended, &ended["result"]["status"]), (&wanted, &json!(201)));
    let change = r#"UPDATE api_request SET operation = 'BOOKING_OFFERS' WHERE "tenantId" = $1"#;
    neighbor.database.execute(change, &[&neighbor.tenant]).await.expect("the store");
    assert_eq!(ask(Method::GET, &path(&request)).await.problem(404, "NOT_FOUND", None), unknown);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn forgets_a_queued_request_that_can_go_better_next_time() {
    let roads = Roads::new("map");
    let replica = Replica::new("forgets", &roads, &[]).await;
    roads.turn(false);
    let request = small("omaha");
    assert_eq!(replica.queue(&request).await.status, 202);
    replica.work();
    let (status, problem, wait) = replica.end(&request).await;
    let wanted = json!({ "error": "ROUTING_UNAVAILABLE", "message": "Road routing unavailable", "retryable": true });
    assert_eq!((status, &problem, wait), (json!(503), &wanted, Value::Null));
    assert_eq!(replica.host.stored(&request).await, None);
    roads.turn(true);
    let queued = replica.queue(&request).await;
    assert!([201, 202].contains(&queued.status), "{queued:?}");
    assert_eq!(replica.end(&request).await.0, 201);
    roads.turn(false);
    let other = small("omaha");
    replica.queue(&other).await;
    assert_eq!(replica.end(&other).await.0, 503);
    roads.turn(true);
    let answer = replica.host.daily(&other).await;
    let status = replica.ask(&other).await.json();
    assert_eq!((answer.status, &status["result"]["body"]), (201, &answer.json()));
    assert!(status["queuedAt"].is_null() && status["startedAt"].is_null(), "that was an earlier try: {status}");

    // One that would fail every time is kept, and so is its end.
    let lost = small("lincoln");
    replica.queue(&lost).await;
    let (status, problem, _) = replica.end(&lost).await;
    assert_eq!((status, &problem["error"]), (json!(422), &json!("INCOMPLETE_FACTS")));
    assert_eq!(replica.host.stored(&lost).await, Some(("COMPLETED".into(), Some(422))));
    assert_eq!(replica.queue(&lost).await.status, 422);
    assert_eq!(replica.job(&lost).await.0, "DONE");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn queues_only_so_many_requests_of_one_client() {
    let roads = Roads::new("map");
    let replica = Replica::new("limit", &roads, &[("SCHEDULER_DAILY_QUEUE_TENANT_LIMIT", "2")]).await;
    let requests = [small("omaha"), small("omaha"), small("omaha")];
    for request in &requests[..2] {
        assert_eq!(replica.queue(request).await.status, 202);
    }
    let message = replica.queue(&requests[2]).await.problem(429, "BUSY", Some("30"));
    assert_eq!(message, "This tenant already has 2 daily calculations queued or running");
    assert_eq!(replica.host.stored(&requests[2]).await, None);
    replica.ask(&requests[2]).await.problem(404, "NOT_FOUND", None);
    assert_eq!(replica.queue(&requests[0]).await.status, 202, "it is in the queue already");
    let neighbor = Host::of(&replica.host.base, connect(owner().dbname(&replica.name)).await).await;
    assert_eq!(queue(&neighbor, &requests[2]).await.status, 202);
    replica.work();
    for request in &requests[..2] {
        assert_eq!(replica.end(request).await.0, 201);
    }
    assert!([201, 202].contains(&replica.queue(&requests[2]).await.status));
    assert_eq!(replica.end(&requests[2]).await.0, 201);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn gives_up_requests_that_waited_too_long_or_failed_too_often() {
    let roads = Roads::new("map");
    let replica = Replica::new("gives_up", &roads, &[("SCHEDULER_DAILY_QUEUE_MAX_WAIT_MINUTES", "7")]).await;
    let [late, almost, unlucky, broken] = [small("omaha"), small("omaha"), small("omaha"), small("omaha")];
    for request in [&late, &almost, &unlucky, &broken] {
        assert_eq!(replica.queue(request).await.status, 202);
    }
    replica.change(&late, r#""queuedAt" = clock_timestamp() - INTERVAL '421 seconds'"#).await;
    replica.change(&almost, r#""queuedAt" = clock_timestamp() - INTERVAL '390 seconds', attempts = 2"#).await;
    replica.change(&unlucky, "attempts = 3").await;
    replica.change(&broken, r#""requestJson" = '{}'"#).await;
    replica.work();
    let (status, problem, wait) = replica.end(&late).await;
    let message = "The request waited longer than 7 minutes in the queue without starting; send it again";
    let busy = json!({ "error": "BUSY", "message": message, "retryable": true });
    assert_eq!((status, problem, wait), (json!(429), busy, json!(30)));
    let (status, problem, wait) = replica.end(&unlucky).await;
    let message = "The calculation stopped 3 times before it finished; send the request again";
    let unavailable = json!({ "error": "CALCULATION_UNAVAILABLE", "message": message, "retryable": true });
    assert_eq!((status, problem, wait), (json!(503), unavailable, Value::Null));
    let (status, problem, _) = replica.end(&broken).await;
    assert_eq!((status, &problem["error"]), (json!(500), &json!("INTERNAL_ERROR")));
    assert_eq!(replica.end(&almost).await.0, 201);
    assert_eq!(replica.number("scheduler_daily_queue_expired_total"), Some(1.0));
    assert_eq!(replica.number("scheduler_daily_queue_started_total"), Some(2.0));
    for request in [&late, &unlucky, &broken] {
        assert_eq!(replica.host.stored(request).await, None);
        assert!([201, 202].contains(&replica.queue(request).await.status));
        assert_eq!(replica.end(request).await.0, 201);
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn takes_over_from_a_replica_that_is_gone() {
    let roads = Roads::new("map");
    let replica = Replica::new("takes_over", &roads, &[("SCHEDULER_DAILY_QUEUE_POLL_MS", "50")]).await;
    let request = small("omaha");
    assert_eq!(replica.queue(&request).await.status, 202);
    let gone = r#"state = 'RUNNING', worker = 'gone', attempts = 1, "startedAt" = clock_timestamp(),
        "leaseExpiresAt" = clock_timestamp() + INTERVAL '1 minute'"#;
    replica.change(&request, gone).await;
    replica.work();
    sleep(Duration::from_millis(300)).await;
    let status = replica.ask(&request).await;
    assert_eq!((status.header(RETRY_AFTER), &status.json()["state"]), (Some("3"), &json!("RUNNING")));
    assert!(status.json()["startedAt"].is_string(), "{status:?}");
    replica.change(&request, r#""leaseExpiresAt" = clock_timestamp()"#).await;
    assert_eq!(replica.end(&request).await.0, 201);
    let (state, attempts, _) = replica.job(&request).await;
    assert_eq!((state.as_str(), attempts), ("DONE", 2));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn cancels_a_request_that_waits() {
    let roads = Roads::new("map");
    let replica = Replica::new("cancels_waiting", &roads, &[]).await;
    let request = small("omaha");
    assert_eq!(replica.queue(&request).await.status, 202);
    let cancelled = replica.cancel(&request).await;
    assert_eq!((cancelled.status, cancelled.body.as_str(), cancelled.header(CONTENT_LENGTH)), (202, "", Some("0")));
    let (status, problem, wait) = replica.end(&request).await;
    let wanted = json!({ "error": "CANCELLED", "message": CANCELLED, "retryable": false });
    assert_eq!((status, problem, wait), (json!(409), wanted, Value::Null));
    assert_eq!(replica.host.stored(&request).await, None);
    replica.cancel(&request).await.problem(404, "NOT_FOUND", None);
    // Nobody worked on it, and it runs when it is sent again.
    replica.work();
    let queued = replica.queue(&request).await;
    assert!([201, 202].contains(&queued.status), "{queued:?}");
    assert_eq!(replica.end(&request).await.0, 201);
    replica.cancel(&request).await.problem(404, "NOT_FOUND", None);
    assert_eq!(replica.ask(&request).await.json()["result"]["status"], 201);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn cancels_a_request_that_runs_wherever_it_does() {
    let roads = Roads::new("map");
    let settings = [("SCHEDULER_SEARCH_BACKGROUND_LIMIT", "2")];
    let (replica, began) = (Replica::new("cancels_running", &roads, &settings).await, Instant::now());
    let other = replica.another(&[]).await;
    replica.work();
    let (queued, called) = (endless("omaha"), endless("omaha"));
    assert_eq!(replica.queue(&queued).await.status, 202);
    let call = replica.call(&called).await;
    replica.runs(2.0).await;
    let running = other.ask(&called).await.json();
    assert_eq!(running, json!({ "requestId": id(&called), "operation": "DAILY_PROPOSAL", "state": "RUNNING" }));
    assert_eq!(other.ask(&queued).await.json()["state"], "RUNNING");
    for request in [&queued, &called] {
        assert_eq!(other.cancel(request).await.status, 202);
    }
    assert_eq!(call.await.expect("no panic").problem(409, "CANCELLED", None), CANCELLED);
    let (status, problem, _) = other.end(&queued).await;
    assert_eq!((status, &problem["message"]), (json!(409), &json!(CANCELLED)));
    replica.runs(0.0).await;
    assert!(began.elapsed() < Duration::from_secs(20), "the search went on for {:?}", began.elapsed());
    assert_eq!(replica.number("scheduler_requests_cancelled_total"), Some(2.0));
    for request in [&queued, &called] {
        assert_eq!(replica.host.stored(request).await, None);
        other.cancel(request).await.problem(404, "NOT_FOUND", None);
    }
    other.ask(&called).await.problem(404, "NOT_FOUND", None);
    // A Java worker looks there.
    let flag = r#"SELECT "cancelRequested" FROM api_daily_job WHERE "requestId" = $1"#;
    assert!(other.host.database.query_one(flag, &[&id(&queued)]).await.expect("the job").get::<_, bool>(0));

    // Sent again it runs again. A Java scheduler that is asked to cancel it says so in the queue only.
    assert_eq!(replica.queue(&queued).await.status, 202);
    replica.runs(1.0).await;
    sleep(Duration::from_millis(1200)).await;
    assert_eq!(replica.ask(&queued).await.json()["state"], "RUNNING");
    replica.change(&queued, r#""cancelRequested" = TRUE"#).await;
    assert_eq!(replica.end(&queued).await.0, 409);
    replica.runs(0.0).await;
}

#[tokio::test]
#[ignore = "needs a database"]
async fn takes_the_next_request_as_soon_as_one_is_cancelled() {
    let replica = Replica::new("cancels_soon", &Roads::new("map"), &[]).await;
    // With many visits at few places the solver is slow to notice that it has to stop.
    let mut long = request("omaha", 48, 12, json!({ "costSearchSeconds": 60 }));
    for (index, visit) in long["snapshot"]["appointments"].as_array_mut().expect("visits").iter_mut().enumerate() {
        visit["location"] = json!({ "lat": 41.2 + 0.02 * (index % 3) as f64, "lng": -96.05 });
    }
    for _ in 0..3 {
        let long = renamed(&long);
        let call = replica.call(&long).await;
        replica.runs(1.0).await;
        assert_eq!(replica.cancel(&long).await.status, 202);
        call.await.expect("no panic").problem(409, "CANCELLED", None);
        // The only slot is free in a moment, though the search was to go on for a minute.
        let next = replica.host.daily(&small("omaha")).await;
        assert_eq!(next.status, 201, "{next:?}");
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn keeps_no_answer_that_comes_too_late() {
    let replica = Replica::new("too_late", &Roads::new("map"), &[]).await;
    replica.work();
    // The host cancels just before the answer is kept: first the request, and then only what is in the queue.
    for flag in [
        r#"UPDATE api_request SET "cancelRequestedAt" = clock_timestamp() WHERE "requestId" = NEW."requestId""#,
        r#"UPDATE api_daily_job SET "cancelRequested" = TRUE WHERE "requestId" = NEW."requestId""#,
    ] {
        let cancel = format!(
            "CREATE OR REPLACE FUNCTION cancel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN {flag}; RETURN NEW; END $$;
            CREATE OR REPLACE TRIGGER cancel BEFORE INSERT ON api_daily_proposal FOR EACH ROW EXECUTE FUNCTION cancel()"
        );
        replica.host.database.batch_execute(&cancel).await.expect("a trigger");
        let queued = small("omaha");
        replica.queue(&queued).await;
        assert_eq!(replica.end(&queued).await.0, 409);
        assert_eq!(replica.host.stored(&queued).await, None);
        let called = replica.host.daily(&small("omaha")).await;
        assert_eq!(called.status, if flag.contains("api_request") { 409 } else { 201 });
    }
    let kept = "SELECT count(*) FROM api_daily_proposal";
    assert_eq!(replica.host.database.query_one(kept, &[]).await.expect("the store").get::<_, i64>(0), 1);
    assert_eq!(replica.number("scheduler_requests_cancelled_total"), Some(3.0));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn leaves_a_request_in_the_queue_until_there_is_a_slot() {
    let roads = Roads::new("map");
    let settings = [("SCHEDULER_DAILY_QUEUE_WORKERS", "3"), ("SCHEDULER_DAILY_QUEUE_POLL_MS", "50")];
    let replica = Replica::new("slot", &roads, &settings).await;
    let long = endless("omaha");
    let call = replica.call(&long).await;
    replica.runs(1.0).await;
    replica.work();
    let request = small("omaha");
    assert_eq!(replica.queue(&request).await.status, 202);
    sleep(Duration::from_millis(300)).await;
    let (state, attempts, _) = replica.job(&request).await;
    assert_eq!((state.as_str(), attempts), ("QUEUED", 0));
    // A call would have to wait as well, and so it is refused.
    assert_eq!(replica.host.daily(&small("omaha")).await.status, 429);
    assert_eq!(replica.number("scheduler_admission_rejections_total"), Some(1.0));
    assert_eq!(replica.cancel(&long).await.status, 202);
    assert_eq!(call.await.expect("no panic").status, 409);
    assert_eq!(replica.end(&request).await.0, 201);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn takes_a_request_that_ends_just_now_for_one_that_runs() {
    let replica = Replica::new("just_now", &Roads::new("map"), &[]).await;
    let request = small("omaha");
    assert_eq!(replica.queue(&request).await.status, 202);
    // A call finds that the ID is taken, and it is given back before the call can see by whom.
    let database = &replica.host.database;
    database.batch_execute("BEGIN; SELECT 1 FROM api_request FOR UPDATE").await.expect("a lock");
    let call = replica.call(&request).await;
    replica.waits().await;
    database.batch_execute("DELETE FROM api_request; COMMIT").await.expect("no lock");
    call.await.expect("no panic").problem(429, "BUSY", Some("1"));
    assert_eq!(replica.host.daily(&request).await.status, 201);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn puts_a_request_back_that_has_lost_its_slot() {
    let replica = Replica::new("lost_slot", &Roads::new("map"), &[]).await;
    let (request, long) = (small("omaha"), endless("omaha"));
    assert_eq!(replica.queue(&request).await.status, 202);
    // The worker sees that there is a slot and then has to wait for the request. Meanwhile a call takes the slot.
    let database = &replica.host.database;
    database.batch_execute("BEGIN; LOCK TABLE api_daily_job IN EXCLUSIVE MODE").await.expect("a lock");
    replica.work();
    replica.waits().await;
    let call = replica.call(&long).await;
    replica.runs(1.0).await;
    database.batch_execute("COMMIT").await.expect("no lock");
    until(async || replica.number("scheduler_daily_queue_started_total") == Some(1.0)).await;
    until(async || replica.job(&request).await.0 == "QUEUED").await;
    let (_, attempts, rest) = replica.job(&request).await;
    assert!(attempts == 0 && rest <= 0.0, "it was not its fault, and it need not rest: {attempts} {rest}");
    assert_eq!(replica.cancel(&long).await.status, 202);
    assert_eq!((replica.end(&request).await.0, replica.job(&request).await.1), (json!(201), 1));
    assert_eq!(call.await.expect("no panic").status, 409);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn puts_back_what_it_has_no_time_for_when_it_stops() {
    let roads = Roads::new("map");
    let settings = [("SCHEDULER_DAILY_QUEUE_WORKERS", "2"), ("SCHEDULER_SEARCH_BACKGROUND_LIMIT", "3")];
    let replica = Replica::new("stops", &roads, &settings).await;
    let work = replica.work();
    let (mut short, long, called) = (small("omaha"), endless("omaha"), endless("omaha"));
    // No other day goes there, so its roads are not in the store and it has to wait for them.
    short["snapshot"]["appointments"][0]["location"]["lat"] = json!(41.3);
    assert_eq!(replica.queue(&long).await.status, 202);
    let call = replica.call(&called).await;
    replica.runs(2.0).await;
    roads.hold(true);
    assert_eq!(replica.queue(&short).await.status, 202);
    until(async || replica.job(&short).await.0 == "RUNNING").await;
    replica.scheduler.enter(Stage::Draining);
    let waits = small("omaha");
    assert_eq!(replica.queue(&waits).await.status, 202, "it still answers calls");
    roads.hold(false);
    assert_eq!(replica.end(&short).await.0, 201, "it ends what it has begun");
    assert_eq!(replica.job(&waits).await.0, "QUEUED", "it begins nothing more");
    assert!(!work.is_finished());
    replica.scheduler.enter(Stage::Drained);
    work.await.expect("no panic");
    let (state, attempts, rest) = replica.job(&long).await;
    assert_eq!((state.as_str(), attempts), ("QUEUED", 0), "a stop is not the request's fault");
    assert!(rest <= 0.0, "it does not have to rest for {rest} s");
    assert_eq!(replica.host.stored(&long).await, Some(("IN_PROGRESS".into(), None)));
    let status = replica.ask(&long).await.json();
    assert!(status["state"] == "QUEUED" && status["startedAt"].is_null(), "{status}");

    // Calls have longer, but not forever.
    assert!(!call.is_finished());
    replica.scheduler.enter(Stage::Closed);
    let message = call.await.expect("no panic").problem(503, "CALCULATION_UNAVAILABLE", None);
    assert_eq!(message, "The scheduler was stopped before the calculation was done; send the request again");
    assert_eq!(replica.host.stored(&called).await, None);

    let other = replica.another(&[]).await;
    other.work();
    assert_eq!(other.end(&waits).await.0, 201);
    until(async || other.job(&long).await.0 == "RUNNING").await;
    assert_eq!(other.cancel(&long).await.status, 202);
    assert_eq!(other.end(&long).await.0, 409);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn does_not_put_back_what_the_host_has_cancelled() {
    let replica = Replica::new("stops_cancelled", &Roads::new("map"), &[]).await;
    let work = replica.work();
    let long = endless("omaha");
    assert_eq!(replica.queue(&long).await.status, 202);
    replica.runs(1.0).await;
    assert_eq!(replica.cancel(&long).await.status, 202);
    replica.scheduler.enter(Stage::Drained);
    work.await.expect("no panic");
    assert_eq!((replica.end(&long).await.0, replica.host.stored(&long).await), (json!(409), None));
    assert_eq!(replica.number("scheduler_requests_cancelled_total"), Some(1.0));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn tries_again_later_when_the_store_fails() {
    let roads = Roads::new("map");
    let replica = Replica::new("fails", &roads, &[]).await;
    let refuse = "ALTER TABLE api_daily_proposal ADD CONSTRAINT nothing CHECK (id = '') NOT VALID";
    replica.host.database.batch_execute(refuse).await.expect("a constraint");
    replica.work();
    let (request, given_up) = (small("omaha"), small("omaha"));
    for (request, failures) in [(&given_up, 1.0), (&request, 2.0)] {
        assert_eq!(replica.queue(request).await.status, 202);
        until(async || replica.number("scheduler_daily_queue_failed_total") == Some(failures)).await;
        until(async || replica.job(request).await.0 == "QUEUED").await;
    }
    let (_, attempts, rest) = replica.job(&request).await;
    assert!(attempts == 1 && (25.0..=30.0).contains(&rest), "{attempts} {rest}");
    assert_eq!(replica.host.stored(&request).await, Some(("IN_PROGRESS".into(), None)));
    // A call has nobody who tries again, so its host is told.
    let called = small("omaha");
    replica.host.daily(&called).await.problem(500, "INTERNAL_ERROR", None);
    assert_eq!(replica.host.stored(&called).await, None);
    replica.host.database.batch_execute("ALTER TABLE api_daily_proposal DROP CONSTRAINT nothing").await.expect("none");
    replica.change(&request, r#""notBefore" = clock_timestamp()"#).await;
    assert_eq!(replica.end(&request).await.0, 201);
    assert_eq!(replica.job(&request).await.1, 2);
    // One that is sent anew does not have to rest.
    assert_eq!((replica.cancel(&given_up).await.status, replica.end(&given_up).await.0), (202, json!(409)));
    replica.queue(&given_up).await;
    assert!(replica.job(&given_up).await.2 <= 0.0);
    assert_eq!((replica.end(&given_up).await.0, replica.job(&given_up).await.1), (json!(201), 1));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn shows_the_operator_how_it_goes() {
    let roads = Roads::new("map");
    let replica = Replica::new("metrics", &roads, &[]).await;
    let mut monitor = replica.another(&[]).await.host;
    monitor.base = serve(management(replica.scheduler.clone())).await.to_string();
    let look = async |path| monitor.call(Method::GET, path, None, "").await;
    let health = look("/actuator/health").await;
    assert_eq!((health.status, health.body.as_str()), (503, r#"{"status":"DOWN"}"#), "Ames has no roads");
    let request = small("omaha");
    replica.queue(&request).await;
    replica.work();
    replica.end(&request).await;
    assert_eq!(replica.host.daily(&small("omaha")).await.status, 201);
    replica.host.daily(&small("ames")).await.problem(503, "ROUTING_UNAVAILABLE", None);
    replica.host.call(Method::DELETE, &path(&request), Some(&replica.host.token), "").await;
    replica.host.call(Method::GET, "/api/v1/any\"thing", Some(&replica.host.token), "").await;
    replica.host.call(Method::PUT, "/api/v1/daily/proposals", Some(&replica.host.token), "").await;
    replica.host.call(Method::GET, &path(&request), None, "").await;
    let page = look("/actuator/prometheus").await;
    assert_eq!((page.status, page.header("content-type")), (200, Some("text/plain;version=0.0.4;charset=utf-8")));
    for line in [
        r#"scheduler_replica_info{role="all"} 1"#,
        "scheduler_admission_background_limit 1",
        "scheduler_admission_active 0",
        "scheduler_admission_queued 0",
        "scheduler_admission_rejections_total 0",
        "scheduler_daily_queue_started_total 1",
        // One batch for the queued request, whose roads the call finds in the store.
        r#"scheduler_routing_leg_requests_total{metro="omaha"} 1"#,
        r#"scheduler_routing_pairs_total{metro="omaha"} 54"#,
        r#"scheduler_routing_leg_requests_total{metro="ames"} 0"#,
        r#"http_server_requests_seconds_count{method="POST",outcome="SUCCESS",status="202",uri="/api/v1/daily/proposals"} 1"#,
        r#"http_server_requests_seconds_count{method="POST",outcome="SUCCESS",status="201",uri="/api/v1/daily/proposals"} 1"#,
        r#"http_server_requests_seconds_count{method="POST",outcome="SERVER_ERROR",status="503",uri="/api/v1/daily/proposals"} 1"#,
        r#"http_server_requests_seconds_count{method="OTHER",outcome="CLIENT_ERROR",status="405",uri="/api/v1/daily/proposals"} 1"#,
        r#"http_server_requests_seconds_count{method="DELETE",outcome="CLIENT_ERROR",status="404",uri="/api/v1/requests/{requestId}"} 1"#,
        r#"http_server_requests_seconds_count{method="GET",outcome="CLIENT_ERROR",status="404",uri="UNKNOWN"} 1"#,
        r#"http_server_requests_seconds_count{method="GET",outcome="CLIENT_ERROR",status="401",uri="UNKNOWN"} 1"#,
        r#"scheduler_request_phase_seconds_count{operation="POST /api/v1/daily/proposals",phase="routing"} 2"#,
        r#"scheduler_request_phase_seconds_count{operation="QUEUED DAILY_PROPOSAL",phase="calculation"} 1"#,
    ] {
        assert!(page.body.lines().any(|other| other == line), "{line}\n{}", page.body);
    }
    assert!(!page.body.contains(r#"phase="commit""#), "only searches for offers have that one");
}
