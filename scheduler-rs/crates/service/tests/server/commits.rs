//! Commits of a proposal, and who a token belongs to.

use crate::host::{Answer, Host, Roads, database, small};
use axum::http::Method;
use futures_util::future::join_all;
use serde_json::{Value, json};
use uuid::Uuid;

/// A host with the roads that it needs, and a request for a day with two technicians.
async fn host() -> (Host, Value) {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let host = Host::start(&[("ROUTING_METRO_URLS", &format!("omaha={}", roads.serve().await))]).await;
    let mut request = small("omaha");
    request["snapshot"]["technicianDays"][0]["lastModified"] = "2026-10-11T21:04:17.123456789Z".into();
    (host, request)
}

/// Every technician-day of a request in the version that it names.
fn versions(request: &Value) -> Vec<Value> {
    let days = request["snapshot"]["technicianDays"].as_array().expect("technician-days").iter();
    let version =
        |day: &Value| ["technicianId", "serviceDate", "lastModified"].map(|name| (name.into(), day[name].clone()));
    days.map(|day| Value::Object(version(day).into_iter().collect())).collect()
}

fn commit(days: &[Value]) -> Value {
    json!({ "requestId": Uuid::new_v4().to_string(), "technicianDays": days })
}

impl Host {
    async fn commit(&self, proposal: &str, request: &Value) -> Answer {
        let path = format!("/api/v1/daily/proposals/{proposal}/commit");
        self.call(Method::POST, &path, Some(&self.token), request.to_string()).await
    }

    /// Asks for a proposal, and gives its ID and what it proposes.
    async fn proposal(&self, request: &Value) -> (String, Value) {
        let answer = self.daily(&crate::host::renamed(request)).await;
        assert_eq!(answer.status, 201, "{answer:?}");
        let proposal = answer.json();
        assert_eq!(proposal["decision"], "IMPROVED");
        (proposal["proposalId"].as_str().expect("an ID").into(), proposal)
    }

    /// The status of a proposal, whether its commit has a time, and how many receipts the client has.
    async fn committed(&self, proposal: &str) -> (String, bool, i64) {
        let select = r#"SELECT status, "committedAt" IS NOT NULL,
            (SELECT count(*) FROM api_commit_receipt WHERE "tenantId" = $1) FROM api_daily_proposal WHERE id = $2"#;
        let row = self.database.query_one(select, &[&self.tenant, &proposal]).await.expect("the proposal");
        (row.get(0), row.get(1), row.get(2))
    }

    async fn change(&self, change: &str) {
        assert_eq!(self.database.execute(change, &[&self.tenant]).await.expect("the store"), 1, "{change}");
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn tells_a_host_who_it_is() {
    let host = Host::start(&[]).await;
    let answer = host.call(Method::GET, "/api/v1/whoami", Some(&host.token), "").await;
    assert_eq!((answer.status, answer.json()), (200, json!({ "tenantId": host.tenant })));
    assert_eq!(host.call(Method::GET, "/api/v1/whoami", None, "").await.status, 401);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn commits_a_proposal_once_and_gives_the_receipt_again() {
    let (host, day) = host().await;
    let (id, proposal) = host.proposal(&day).await;
    assert_eq!(host.committed(&id).await, ("PROPOSED".into(), false, 0));
    // The order of the days does not matter.
    let request = commit(&versions(&day).into_iter().rev().collect::<Vec<_>>());
    let answer = host.commit(&id, &request).await;
    assert_eq!(answer.status, 200, "{answer:?}");
    let receipt = answer.json();
    let stops = proposal["routes"].as_array().expect("routes").iter().flat_map(|route| {
        let stops = route["stops"].as_array().expect("stops").iter();
        stops.map(move |stop| {
            json!({
                "appointmentId": stop["appointmentId"], "technicianId": route["technicianId"],
                "serviceDate": route["serviceDate"], "sequence": stop["sequence"],
                "plannedStart": stop["plannedStart"], "plannedEnd": stop["plannedEnd"],
            })
        })
    });
    let stops: Vec<Value> = stops.collect();
    assert_eq!(stops.len(), 6);
    let number = receipt["receiptId"].as_str().expect("an ID").to_owned();
    assert!(number.starts_with("rcpt-"), "{number}");
    assert_eq!(receipt, json!({ "receiptId": number, "assignments": stops, "technicianDays": versions(&day) }));
    assert_eq!(host.committed(&id).await, ("COMMITTED".into(), true, 1));
    let same = r#"SELECT c."receiptJson" = r."responseJson" AND c.id = $2 AND r.operation = 'DAILY_COMMIT'
        FROM api_commit_receipt c JOIN api_request r USING ("tenantId", "requestId") WHERE c."tenantId" = $1"#;
    assert!(host.database.query_one(same, &[&host.tenant, &number]).await.expect("the receipt").get::<_, bool>(0));

    // A receipt is given again whenever it is asked for, even when the day could no longer be committed.
    host.change(r#"UPDATE api_daily_proposal SET "serviceDate" = '2026-10-12' WHERE "tenantId" = $1"#).await;
    assert_eq!(host.commit(&id, &request).await.body, answer.body);
    let message = host.commit(&id, &commit(&versions(&day))).await.problem(409, "NOT_COMMITTABLE", None);
    assert_eq!(message, format!("Proposal was already committed as {number}"));
    assert_eq!(host.committed(&id).await.2, 1);
    let status = host
        .call(
            Method::GET,
            &format!("/api/v1/requests/{}", request["requestId"].as_str().expect("an ID")),
            Some(&host.token),
            "",
        )
        .await;
    let message = status.problem(404, "NOT_FOUND", None);
    assert_eq!(message, "No daily or repair proposal request with this requestId");
    // A few moments before old records are all gone, a proposal can be without its receipt.
    host.change(r#"DELETE FROM api_commit_receipt WHERE "tenantId" = $1"#).await;
    let message = host.commit(&id, &commit(&versions(&day))).await.problem(409, "NOT_COMMITTABLE", None);
    assert_eq!(message, "Proposal is COMMITTED");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn does_not_commit_what_the_host_changed_since() {
    let (host, day) = host().await;
    let (id, _) = host.proposal(&day).await;
    let days = versions(&day);
    for (changed, now) in [(0, "2026-10-11T21:04:17.123456788Z"), (1, "2026-10-11T21:04:17.123457Z")] {
        let mut newer = days.clone();
        newer[changed]["lastModified"] = now.into();
        let request = commit(&newer);
        let answer = host.commit(&id, &request).await;
        let stale = json!({
            "error": "STALE", "message": "Technician-day changed since the proposal was computed", "retryable": false,
            "changed": [days[changed]],
        });
        assert_eq!((answer.status, answer.json()), (409, stale));
        assert_eq!(host.commit(&id, &request).await.body, answer.body);
    }
    assert_eq!(host.committed(&id).await, ("PROPOSED".into(), false, 0));
    // The same moment written in another way is the same version.
    let mut same = days.clone();
    same[1]["lastModified"] = "2026-10-11T16:04:17.123456000-05:00".into();
    assert_eq!(host.commit(&id, &commit(&same)).await.status, 200);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn commits_only_what_the_client_may() {
    let (host, day) = host().await;
    let (id, _) = host.proposal(&day).await;
    let days = versions(&day);
    let neighbor = Host::of(&host.base, database().await).await;
    for (other, name) in [(&host, "prop-1"), (&neighbor, id.as_str())] {
        let message = other.commit(name, &commit(&days)).await.problem(404, "NOT_FOUND", None);
        assert_eq!(message, "Proposal not found");
    }
    let decide = |decision: &str| {
        format!(
            r#"UPDATE api_daily_proposal SET "proposalJson" = jsonb_set("proposalJson", '{{decision}}', '"{decision}"') WHERE "tenantId" = $1"#
        )
    };
    for decision in ["NO_IMPROVEMENT", "REJECTED_BY_POLICY"] {
        host.change(&decide(decision)).await;
        let message = host.commit(&id, &commit(&days)).await.problem(409, "NOT_COMMITTABLE", None);
        assert_eq!(message, format!("Only IMPROVED proposals can be committed; this one is {decision}"));
    }
    host.change(&decide("IMPROVED")).await;

    let date = day["serviceDate"].as_str().expect("a date");
    let another = |technician: &str| json!({ "technicianId": technician, "serviceDate": date, "lastModified": "2026-10-10T16:30:00Z" });
    for (sent, missing, extra) in [
        (vec![days[0].clone()], format!("tech-1 on {date}"), String::new()),
        ([&days[..], &[another("b"), another("a")]].concat(), String::new(), format!("a on {date}, b on {date}")),
        (vec![another("tech")], format!("tech-0 on {date}, tech-1 on {date}"), format!("tech on {date}")),
    ] {
        let message = host.commit(&id, &commit(&sent)).await.problem(400, "INVALID_REQUEST", None);
        let what = "technicianDays must list exactly the technician-days the proposal covers";
        assert_eq!(message, format!("{what}; missing [{missing}], not covered [{extra}]"));
    }

    host.change(r#"UPDATE api_daily_proposal SET "serviceDate" = '2026-10-12' WHERE "tenantId" = $1"#).await;
    let message = host.commit(&id, &commit(&days)).await.problem(422, "INCOMPLETE_FACTS", None);
    assert_eq!(message, "Routes for 2026-10-12 are frozen from 6 a.m. local time");
    let back = format!(r#"UPDATE api_daily_proposal SET "serviceDate" = '{date}' WHERE "tenantId" = $1"#);
    host.change(&back).await;
    assert_eq!(host.committed(&id).await, ("PROPOSED".into(), false, 0));
    assert_eq!(host.commit(&id, &commit(&days)).await.status, 200);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn claims_nothing_for_a_commit_that_is_malformed() {
    let (host, day) = host().await;
    let (id, _) = host.proposal(&day).await;
    let request = commit(&versions(&day));
    let post = async |name: &str, body: &str| {
        host.call(Method::POST, &format!("/api/v1/daily/proposals/{name}/commit"), Some(&host.token), body.to_owned())
            .await
    };
    for (name, body, message) in [
        ("%20", request.to_string(), "Invalid proposalId"),
        ("%FF", request.to_string(), "Invalid proposalId"),
        // The path is looked at first.
        ("%20", "{".into(), "Invalid proposalId"),
        (&id, "{\"requestId\":".into(), "Malformed JSON: expected a value and found the end at line 1, column 14"),
    ] {
        assert_eq!(post(name, &body).await.problem(400, "INVALID_REQUEST", None), message);
    }
    assert_eq!(host.stored(&request).await, None);
    assert_eq!(host.commit(&id, &request).await.status, 200);
    let (other, _) = host.proposal(&day).await;
    let message = host.commit(&other, &request).await.problem(400, "INVALID_REQUEST", None);
    assert_eq!(message, "requestId was already used with a different request");
    let spoil = r#"UPDATE api_request SET "responseJson" = jsonb_set("responseJson", '{assignments,0,sequence}', '-1')
        WHERE "tenantId" = $1 AND operation = 'DAILY_COMMIT'"#;
    host.change(spoil).await;
    host.commit(&id, &request).await.problem(500, "INTERNAL_ERROR", None);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn commits_once_however_many_ask() {
    let (host, day) = host().await;
    let (id, _) = host.proposal(&day).await;
    let days = versions(&day);
    let requests: Vec<Value> = (0..6).map(|_| commit(&days)).collect();
    let answers = join_all(requests.iter().map(|request| host.commit(&id, request))).await;
    let (given, refused): (Vec<_>, Vec<_>) = answers.iter().partition(|answer| answer.status == 200);
    let [receipt] = &given[..] else { panic!("one receipt: {answers:?}") };
    let what = format!("Proposal was already committed as {}", receipt.json()["receiptId"].as_str().expect("an ID"));
    assert!(refused.iter().all(|answer| answer.problem(409, "NOT_COMMITTABLE", None) == what), "{refused:?}");
    assert_eq!(host.committed(&id).await, ("COMMITTED".into(), true, 1));

    // The same request at the same time waits for its own answer.
    let (id, _) = host.proposal(&day).await;
    let request = commit(&days);
    let answers = join_all((0..6).map(|_| host.commit(&id, &request))).await;
    assert!(answers.iter().all(|answer| answer.status == 200 && answer.body == answers[0].body), "{answers:?}");
    assert_eq!(host.committed(&id).await.2, 2);
}
