//! Calls that the host waits for, and the health of the scheduler.

use crate::common::serve;
use crate::host::{
    DATABASE, Host, Roads, cable, connect, database, large, owner, renamed, request, small, until, variables,
};
use crate::replica::Replica;
use axum::Router;
use axum::extract::State;
use axum::http::header::{ALLOW, CONTENT_LENGTH, RETRY_AFTER, WWW_AUTHENTICATE};
use axum::http::{Method, StatusCode};
use axum::routing::get;
use serde_json::{Value, json};
use service::api::VERSION;
use service::draft::Point;
use service::settings::Settings;
use service::store::{Drive, MIGRATIONS, Store};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::sleep;
use uuid::Uuid;

#[tokio::test]
#[ignore = "needs a database"]
async fn tells_whether_it_can_work() {
    let (one, two) = (Roads::new("map-1"), Roads::new("map-1"));
    let (first, second) = (one.serve().await, two.serve().await);
    let nominatim = serve(Router::new().route("/status", get(async || "OK"))).await.to_string();
    let metros = format!("single={first},double={first}|{second}");
    let mode =
        [("ROUTING_METRO_URLS", metros.as_str()), ("GEOCODING_MODE", "NOMINATIM"), ("NOMINATIM_URL", &nominatim)];
    let host = Host::start(&mode).await;
    let health = async || host.call(Method::GET, "/health", None, "").await;
    let up = |detail: Value| json!({ "status": "up", "detail": detail });
    let answer = health().await;
    assert_eq!(answer.status, 200, "{answer:?}");
    assert!(answer.body.contains(r#""role":"daily""#));
    assert_eq!(
        answer.json(),
        json!({
            "status": "ok", "role": "daily", "release": "dev", "revision": "0123abc",
            "components": {
                "database": up(Value::Null), "schema": up(Value::Null), "geocoding": up(Value::Null),
                "routing:single": up("map-1".into()), "routing:double": up("map-1 (2 of 2 replicas)".into()),
            },
        })
    );
    one.turn(false);
    let answers = [health().await, health().await];
    let half = up("map-1 (1 of 2 replicas)".into());
    assert!(answers.iter().any(|answer| answer.json()["components"]["routing:double"] == half), "{answers:?}");
    let answer = &answers[1];
    assert_eq!((answer.status, &answer.json()["status"]), (503, &json!("degraded")));
    assert_eq!(answer.json()["components"]["routing:single"], json!({ "status": "down", "detail": "HTTP 502" }));
    assert_eq!(host.call(Method::GET, "/health/live", None, "").await.body, r#"{"status":"ok"}"#);
    // As the containers' own checks ask.
    let mut plain = TcpStream::connect(host.base.trim_start_matches("http://")).await.expect("a connection");
    plain.write_all(b"GET /health/live HTTP/1.0\r\n\r\n").await.expect("a request");
    let mut answer = String::new();
    plain.read_to_string(&mut answer).await.expect("an answer that ends");
    assert!(answer.lines().next().is_some_and(|line| line.contains(" 200 ")), "{answer}");

    let lost = Host::start(&[("JDBC_DATABASE_URL", "jdbc:postgresql://127.0.0.1:9/nothing")]).await;
    let answer = lost.call(Method::GET, "/health", None, "").await;
    // Why is for the operator's log and not for everybody.
    let failed = json!({ "status": "down", "detail": "failed" });
    assert_eq!((answer.status, &answer.json()["components"]), (503, &json!({ "database": failed, "schema": failed })));
    let message = lost.daily(&small("omaha")).await.problem(503, "SERVICE_UNAVAILABLE", Some("1"));
    assert_eq!(message, "The scheduler could not check the token; retry after the Retry-After seconds");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn hears_a_host_out() {
    let host = Host::start(&[]).await;
    let (known, unknown) = (host.token.as_str(), format!("wfs_{}", "x".repeat(43)));
    let stream = TcpStream::connect(host.base.trim_start_matches("http://")).await.expect("a connection");
    // As a proxy does it: a call goes out as a whole, and only then does it look at the answer. The connection serves the
    // next call only if nothing of the last one was left in it.
    let mut stream = BufReader::new(stream);
    for (call, token, megabytes, status) in [
        ("POST /api/v1/daily/proposals", unknown.as_str(), 1, 401),
        ("POST /api/v1/nothing", known, 1, 404),
        ("DELETE /api/v1/repairs/proposals", known, 1, 405),
        ("POST /api/v1/routes/evaluate", known, 15, 413),
        ("POST /api/v1/daily/proposals", unknown.as_str(), 15, 401),
        ("GET /api/v1/whoami", known, 1, 200),
        ("GET /health/live", known, 1, 200),
    ] {
        for chunked in [false, true] {
            let body = " ".repeat(megabytes << 20);
            let size = body.len();
            let (length, body) = if chunked {
                ("transfer-encoding: chunked".into(), format!("{size:x}\r\n{body}\r\n0\r\n\r\n"))
            } else {
                (format!("content-length: {size}"), body)
            };
            let head =
                format!("{call} HTTP/1.1\r\nhost: scheduler\r\nauthorization: Bearer {token}\r\n{length}\r\n\r\n");
            stream.write_all(head.as_bytes()).await.expect("a connection that still stands");
            stream.write_all(body.as_bytes()).await.expect("somebody who listens to the end");
            let (mut answer, mut length) = (String::new(), 0);
            while !answer.ends_with("\r\n\r\n") {
                let from = answer.len();
                assert!(stream.read_line(&mut answer).await.expect("an answer") > 0, "{call} {chunked}: {answer}");
                if let Some(value) = answer[from..].to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().expect("a length");
                }
            }
            assert!(answer.starts_with(&format!("HTTP/1.1 {status} ")), "{call} {chunked}: {answer}");
            stream.read_exact(&mut vec![0; length]).await.expect("the body of the answer");
        }
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn does_not_work_with_another_schema() {
    let (server, other) = (database().await, format!("{DATABASE}_other"));
    for statement in [format!("DROP DATABASE IF EXISTS {other} WITH (FORCE)"), format!("CREATE DATABASE {other}")] {
        server.batch_execute(&statement).await.expect("a new database");
    }
    let database = connect(owner().dbname(&other)).await;
    let history = "CREATE TABLE flyway_schema_history (version TEXT, checksum INTEGER, success BOOLEAN);
        GRANT SELECT ON flyway_schema_history TO scheduler_app";
    database.batch_execute(history).await.expect("the history");
    let url = variables(&[])["JDBC_DATABASE_URL"].replace(DATABASE, &other);
    let host = Host::start(&[("JDBC_DATABASE_URL", &url)]).await;
    let schema = async || {
        let answer = host.call(Method::GET, "/health", None, "").await;
        (answer.status, answer.json()["components"]["schema"].clone())
    };
    let without = |version: &str| {
        let detail = format!("migration {version} is missing or was changed");
        (503, json!({ "status": "down", "detail": detail }))
    };
    let applied = "INSERT INTO flyway_schema_history VALUES ($1, $2, $3)";
    for (version, checksum) in MIGRATIONS {
        for (other, success) in [(checksum + 1, true), (checksum, false)] {
            assert_eq!(schema().await, without(version));
            database.execute(applied, &[&version, &other, &success]).await.expect("a row");
        }
        assert_eq!(schema().await, without(version));
        database.execute(applied, &[&version, &checksum, &true]).await.expect("a row");
    }
    assert_eq!(schema().await, (200, json!({ "status": "up", "detail": null })));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn lets_in_nobody_without_a_token() {
    let host = Host::start(&[]).await;
    let unknown = format!("wfs_{}", "x".repeat(43));
    let refused = async |token: Option<&str>, method, path| {
        let answer = host.call(method, path, token, "{}").await;
        assert_eq!((answer.status, answer.body.as_str()), (401, ""), "{path}");
        let headers =
            [answer.header(WWW_AUTHENTICATE), answer.header(CONTENT_LENGTH), answer.header("x-scheduler-version")];
        assert_eq!(headers, [Some("Bearer"), Some("0"), Some(VERSION)]);
    };
    for (method, path) in [
        (Method::POST, "/api/v1/daily/proposals"),
        (Method::GET, "/api/v1/daily/proposals"),
        (Method::GET, "/api/v1/nothing"),
    ] {
        refused(None, method.clone(), path).await;
        refused(Some(&unknown), method.clone(), path).await;
        refused(Some("nonsense"), method, path).await;
    }

    let known = Some(host.token.as_str());
    let answer = host.call(Method::GET, "/api/v1/nothing?at=all", known, "").await;
    assert_eq!(answer.problem(404, "NOT_FOUND", None), "No operation at GET /api/v1/nothing");
    let answer = host.call(Method::DELETE, "/api/v1/repairs/proposals", known, "").await;
    let message = answer.problem(405, "INVALID_REQUEST", None);
    assert_eq!(message, "DELETE is not allowed on /api/v1/repairs/proposals; use POST");
    assert_eq!((answer.header(ALLOW), answer.header("x-scheduler-version")), (Some("POST"), Some(VERSION)));
    let answer = host.call(Method::POST, "/api/v1/daily/proposals", known, "{").await;
    answer.problem(400, "INVALID_REQUEST", None);
    let answer = host.call(Method::POST, "/api/v1/daily/proposals", known, vec![b' '; 8 * 1024 * 1024 + 1]).await;
    assert_eq!(answer.problem(413, "INVALID_REQUEST", None), "The request body exceeds 8388608 bytes");

    for change in [
        r#"UPDATE tenant SET "disabledAt" = clock_timestamp() WHERE id = $1"#,
        r#"UPDATE tenant_api_token SET "revokedAt" = clock_timestamp() WHERE "tenantId" = $1"#,
    ] {
        let host = Host::of(&host.base, database().await).await;
        assert_eq!(host.call(Method::GET, "/api/v1/nothing", Some(&host.token), "").await.status, 404);
        host.database.execute(change, &[&host.tenant]).await.expect("the store");
        refused(Some(&host.token), Method::GET, "/api/v1/nothing").await;
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn answers_a_request_once_and_keeps_the_answer() {
    let mut roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let token = "a-token-with-thirty-two-characters";
    Arc::get_mut(&mut roads).expect("nobody else").token = Some(token.into());
    let metros = format!("omaha={}", roads.serve().await);
    let settings = [("ROUTING_METRO_URLS", metros.as_str()), ("ROUTING_AUTH_TOKEN", token)];
    let host = Host::start(&settings).await;
    let request = small("omaha");
    let first = host.daily(&request).await;
    assert_eq!((first.status, first.header("x-scheduler-version")), (201, Some(VERSION)), "{first:?}");
    let proposal = first.json();
    assert_eq!(proposal["decision"], "IMPROVED");
    assert_eq!(proposal["costLowerBoundCents"], proposal["costCents"], "a small day is solved to the end");
    // Six visits and two homes: every ordered pair of visits, and each home there and back.
    assert_eq!(roads.asked(), 6 * 5 + 2 * 2 * 6);

    let id = proposal["proposalId"].as_str().expect("an ID");
    let select = r#"SELECT p.status, p."metroId", p."timeZone", p."serviceDate"::text, p."routingIdentity",
            p."inputRevision", p."proposalJson" = r."responseJson", array_agg(d."technicianId" || ' ' || d."lastModified")
        FROM api_daily_proposal p JOIN api_request r USING ("tenantId", "requestId")
        JOIN api_proposal_technician_day d ON d."tenantId" = p."tenantId" AND d."proposalId" = p.id
        WHERE p."tenantId" = $1 AND p.id = $2 GROUP BY p."tenantId", p.id, r."tenantId", r."requestId""#;
    let row = host.database.query_one(select, &[&host.tenant, &id]).await.expect("the proposal");
    let texts: Vec<&str> = (0..6).map(|column| row.get(column)).collect();
    let (date, revision) = (&request["serviceDate"], &proposal["inputRevision"]);
    let wanted = ["PROPOSED", "omaha", "America/Chicago", date.as_str().expect("a date"), &roads.map()];
    assert_eq!((&texts[..5], texts[5]), (&wanted[..], revision.as_str().expect("a digest")));
    let mut days: Vec<String> = row.get(7);
    days.sort_unstable();
    assert!(row.get::<_, bool>(6));
    assert_eq!(days, ["tech-0 2026-10-11T21:04:17.123456Z", "tech-1 2026-10-11T21:04:17.123456Z"]);

    let again = host.daily(&request).await;
    assert_eq!((again.status, &again.body), (201, &first.body));
    let mut other = request.clone();
    other["snapshot"]["rates"]["regularHourly"] = "21".into();
    let message = host.daily(&other).await.problem(400, "INVALID_REQUEST", None);
    assert_eq!(message, "requestId was already used with a different request");
    let repair = json!({
        "requestId": request["requestId"], "snapshot": request["snapshot"],
        "absence": { "technicianId": "tech-0", "serviceDate": date, "window": request["snapshot"]["technicianDays"][0]["shift"] },
    });
    let absent = host.call(Method::POST, "/api/v1/repairs/proposals", Some(&host.token), repair.to_string()).await;
    absent.problem(400, "INVALID_REQUEST", None);
    let change = r#"UPDATE api_request SET operation = 'REPAIR_PROPOSAL' WHERE "tenantId" = $1"#;
    host.database.execute(change, &[&host.tenant]).await.expect("the store");
    assert_eq!(host.daily(&request).await.problem(400, "INVALID_REQUEST", None), message);

    // Another client's ID is its own, and the roads are everybody's.
    let neighbor = Host::start(&settings).await;
    let theirs = neighbor.daily(&request).await;
    assert_eq!(theirs.status, 201);
    assert_ne!(theirs.json()["proposalId"], proposal["proposalId"]);
    assert_eq!(theirs.json()["routes"], proposal["routes"]);
    let repair = renamed(&repair);
    let absent = host.call(Method::POST, "/api/v1/repairs/proposals", Some(&host.token), repair.to_string()).await;
    assert_eq!((absent.status, &absent.json()["reason"]), (201, &json!("Repair feasible")), "{absent:?}");
    let routes = absent.json()["routes"].clone();
    let stops: Vec<usize> = (0..2).map(|route| routes[route]["stops"].as_array().map_or(0, Vec::len)).collect();
    assert_eq!(stops, [0, 6]);
    assert_eq!(roads.asked(), 6 * 5 + 2 * 2 * 6);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn asks_again_for_a_road_only_after_a_month() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let host = Host::start(&[("ROUTING_METRO_URLS", &format!("omaha={}", roads.serve().await))]).await;
    let mut request = small("omaha");
    request["snapshot"]["appointments"][0]["location"]["lat"] = 42.5.into();
    let message = host.daily(&request).await.problem(422, "CURRENT_ROUTES_INFEASIBLE", None);
    assert!(message.contains("tech-0") && message.contains("2 legs with no road"), "{message}");
    let asked = roads.asked();
    assert_eq!(asked, 6 * 5 + 2 * 2 * 6);
    let aged = async |days: i32| {
        let age = r#"UPDATE road_route_cache SET "fetchedAt" = CURRENT_TIMESTAMP - $2 * INTERVAL '1 day' WHERE "mapVersion" = $1"#;
        host.database.execute(age, &[&roads.map(), &f64::from(days)]).await.expect("the store")
    };
    assert_eq!(aged(29).await, asked as u64);
    assert_eq!(host.daily(&renamed(&request)).await.problem(422, "CURRENT_ROUTES_INFEASIBLE", None), message);
    assert_eq!(roads.asked(), asked);
    aged(31).await;
    for _ in 0..2 {
        assert_eq!(host.daily(&renamed(&request)).await.problem(422, "CURRENT_ROUTES_INFEASIBLE", None), message);
        assert_eq!(roads.asked(), 2 * asked);
    }
}

/// The time that a lookup takes must not depend on how many roads are kept, nor on what the database knew of its table or
/// how it went about a lookup when there were only a few.
#[tokio::test]
#[ignore = "needs a database"]
async fn reads_no_more_roads_than_it_needs() {
    let replica = Replica::new("lookup", &Roads::new("map"), &[]).await;
    let fill = async |numbers: &str| {
        let fill = format!(
            r#"INSERT INTO road_route_cache
                (id, "originKey", "destinationKey", profile, "mapVersion", seconds, meters, routable)
            SELECT number, '41.' || 10000 + number / 200 || ',-96.00000', '41.' || 10000 + number % 200 || ',-96.10000',
                'car', 'map', number, 1000, true
            FROM generate_series({numbers}) AS number"#
        );
        replica.host.database.batch_execute(&fill).await.expect("roads");
    };
    let north = |step: i32| 41.1 + f64::from(step) / 1e5;
    let drives: Vec<Drive> =
        (0..300).map(|step| (Point::new(north(step % 200), -96.0), Point::new(north(step / 2), -96.1))).collect();
    let settings = Settings::read(|name| replica.variables.get(name).cloned()).map_err(|what| panic!("{what}"));
    let store = Store::new(settings.expect("settings").database, 1);
    // From here on the database counts the roads no more, as if all others were fetched at once.
    fill("0, 4").await;
    let count = "ALTER TABLE road_route_cache SET (autovacuum_enabled = false)";
    replica.host.database.batch_execute(count).await.expect("a table that is left alone");
    replica.host.database.batch_execute("VACUUM ANALYZE road_route_cache").await.expect("the count");
    for _ in 0..10 {
        assert_eq!(store.roads("map", &drives[..1]).await.expect("roads").len(), 1);
    }
    fill("5, 39999").await;
    let roads = store.roads("map", &drives).await.expect("roads");
    assert_eq!(roads.len(), 300);
    assert_eq!(roads[&drives[299]].map(|road| road.seconds), Some(99 * 200 + 149));
    // A connection tells what it has read when it ends.
    drop(store);
    let mut read = 0;
    until(async || {
        let count = "SELECT seq_tup_read + idx_tup_fetch FROM pg_stat_user_tables WHERE relname = 'road_route_cache'";
        read = replica.host.database.query_one(count, &[]).await.expect("the counts").get::<_, i64>(0);
        read >= 300
    })
    .await;
    assert!(read < 400, "{read} rows");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn keeps_a_refusal_that_would_come_every_time() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let host = Host::start(&[("ROUTING_METRO_URLS", &format!("omaha={}", roads.serve().await))]).await;
    let mut past = small("omaha");
    let text = past.to_string().replace(past["serviceDate"].as_str().expect("a date"), "2026-10-12");
    past = serde_json::from_str(&text).expect("JSON");
    let mut late = small("omaha");
    late["snapshot"]["appointments"][0]["durationMinutes"] = 530.into();
    for (request, error, message) in [
        (small("lincoln"), "INCOMPLETE_FACTS", "No routing service is configured for metro lincoln"),
        (past, "INCOMPLETE_FACTS", "Routes for 2026-10-12 are frozen from 6 a.m. local time"),
        (
            request("omaha", 320, 2, json!({})),
            "INCOMPLETE_FACTS",
            "320 appointments on 2 technician-days are more than one date can have",
        ),
        (late, "CURRENT_ROUTES_INFEASIBLE", "The current routes do not hold, so nothing was proposed"),
    ] {
        let first = host.daily(&request).await;
        assert!(first.problem(422, error, None).starts_with(message), "{first:?}");
        assert_eq!(host.stored(&request).await, Some(("COMPLETED".into(), Some(422))));
        assert_eq!(host.daily(&request).await.body, first.body);
    }
}

#[tokio::test]
#[ignore = "needs a database"]
async fn forgets_a_request_that_can_go_better_next_time() {
    let map = format!("map-{}", Uuid::new_v4());
    let (one, two, other) = (Roads::new(&map), Roads::new(&map), Roads::new("another map"));
    let (first, second, third) = (one.serve().await, two.serve().await, other.serve().await);
    let metros = format!("omaha={first}|{second},blair={first},ames={third}");
    let host = Host::start(&[("ROUTING_METRO_URLS", &metros)]).await;
    one.turn(false);
    let request = small("blair");
    let message = host.daily(&request).await.problem(503, "ROUTING_UNAVAILABLE", None);
    assert_eq!((message.as_str(), host.stored(&request).await), ("Road routing unavailable", None));
    // The other replica answers for the one that is down, whichever is asked first.
    for _ in 0..3 {
        assert_eq!(host.daily(&small("omaha")).await.status, 201);
    }
    one.turn(true);
    assert_eq!(host.daily(&request).await.status, 201);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn finds_places_by_their_address() {
    let result = json!([{
        "lat": "41.21", "lon": "-96.1",
        "address": { "house_number": "7", "road": "Main Street", "postcode": "68130", "country_code": "us" },
    }]);
    let up = Arc::new(AtomicBool::new(true));
    let search = async move |State(up): State<Arc<AtomicBool>>| {
        if up.load(Ordering::SeqCst) { Ok(result.to_string()) } else { Err(StatusCode::INTERNAL_SERVER_ERROR) }
    };
    let nominatim = serve(Router::new().route("/search", get(search)).with_state(up.clone())).await.to_string();
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let metros = format!("omaha={}", roads.serve().await);
    let mode =
        [("ROUTING_METRO_URLS", metros.as_str()), ("GEOCODING_MODE", "NOMINATIM"), ("NOMINATIM_URL", &nominatim)];
    let host = Host::start(&mode).await;
    let mut request = small("omaha");
    let place =
        |line: &str| json!({ "address": { "line1": line, "city": "Omaha", "state": "NE", "postalCode": "68130" } });
    let visits = request["snapshot"]["appointments"].as_array_mut().expect("visits");
    let technician = |visit: &Value| visit["technicianId"].clone();
    let own = visits.iter().position(|visit| technician(visit) == "tech-0").expect("a visit");
    let others = visits.iter().position(|visit| technician(visit) == "tech-1").expect("a visit");
    visits[own]["location"] = place("7 Main St");
    visits[others]["location"] = place("8 Main St");
    up.store(false, Ordering::SeqCst);
    let message = host.daily(&request).await.problem(503, "ROUTING_UNAVAILABLE", None);
    assert_eq!((message.as_str(), host.stored(&request).await), ("Address lookup unavailable", None));
    up.store(true, Ordering::SeqCst);
    let answer = host.daily(&request).await;
    let proposal = answer.json();
    assert_eq!((answer.status, &proposal["routes"][0]["technicianId"]), (201, &json!("tech-0")), "{answer:?}");
    let skipped = &proposal["skippedTechnicianDays"][0];
    assert_eq!((&skipped["technicianId"], &skipped["reason"]), (&json!("tech-1"), &json!("LOCATION_UNRESOLVED")));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn refuses_at_once_what_would_have_to_wait() {
    let (roads, down) = (Roads::new(&format!("map-{}", Uuid::new_v4())), Roads::new("no map"));
    down.turn(false);
    let metros = format!("omaha={},ames={}", roads.serve().await, down.serve().await);
    let host = Arc::new(Host::start(&[("ROUTING_METRO_URLS", &metros)]).await);
    let long = large("omaha");
    let running = tokio::spawn({
        let (host, long) = (host.clone(), long.clone());
        async move { host.daily(&long).await }
    });
    // A request without roads never gets as far as the slot, so it cannot be in the long one's way. It fails for want of
    // roads until the long one has the slot, and is refused before it looks for any from then on.
    let (mut request, mut refused) = (small("ames"), None);
    until(async || {
        request = renamed(&request);
        refused = Some(host.daily(&request).await).filter(|answer| answer.status != 503);
        refused.is_some()
    })
    .await;
    let refused = refused.expect("a refusal");
    assert_eq!(host.stored(&request).await, None);
    let seconds: u64 = refused.header(RETRY_AFTER).expect("a wait").parse().expect("seconds");
    assert!((15..=22).contains(&seconds), "{seconds}");
    let message = refused.problem(429, "BUSY", Some(&seconds.to_string()));
    let ahead = "Daily calculations ahead of this one would not finish in time; retry after the Retry-After seconds";
    assert_eq!(message, ahead);
    let message = host.daily(&long).await.problem(429, "BUSY", Some("1"));
    assert_eq!(message, "A request with this requestId is still running");
    let answer = running.await.expect("no panic");
    assert_eq!(answer.status, 201, "{answer:?}");
    assert_eq!(host.daily(&long).await.body, answer.body);
    assert_eq!(host.daily(&small("omaha")).await.status, 201);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn goes_on_when_the_host_hangs_up() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let host = Arc::new(Host::start(&[("ROUTING_METRO_URLS", &format!("omaha={}", roads.serve().await))]).await);
    let long = large("omaha");
    let call = tokio::spawn({
        let (host, long) = (host.clone(), long.clone());
        async move { host.daily(&long).await }
    });
    until(async || roads.asked() > 0).await;
    call.abort();
    assert!(call.await.is_err());
    until(async || host.stored(&long).await.expect("the request").0 == "COMPLETED").await;
    assert_eq!(host.stored(&long).await, Some(("COMPLETED".into(), Some(201))));
    assert_eq!(host.daily(&long).await.status, 201);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn gets_over_a_lost_database() {
    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let (address, switch) = cable().await;
    let metros = format!("omaha={}", roads.serve().await);
    let database = format!("jdbc:postgresql://{address}/{DATABASE}");
    let settings = [("ROUTING_METRO_URLS", metros.as_str()), ("JDBC_DATABASE_URL", &database)];
    let host = Arc::new(Host::start(&settings).await);
    let long = large("omaha");
    let running = tokio::spawn({
        let (host, long) = (host.clone(), long.clone());
        async move { host.daily(&long).await }
    });
    until(async || roads.asked() > 0).await;
    // The roads are written down before the search begins, which takes a second at least.
    sleep(Duration::from_millis(300)).await;
    switch.send(false).expect("a cable");
    let answer = running.await.expect("no panic");
    let message = answer.problem(503, "SERVICE_UNAVAILABLE", Some("1"));
    let lost = "The scheduler could not reach its database; send the same call again after the Retry-After seconds";
    assert_eq!(message, lost);
    let message = host.daily(&long).await.problem(503, "SERVICE_UNAVAILABLE", Some("1"));
    assert_eq!(message, "The scheduler could not check the token; retry after the Retry-After seconds");

    switch.send(true).expect("a cable");
    // Nobody could give the claim back, so it stays until its lease is over.
    let message = host.daily(&long).await.problem(429, "BUSY", Some("1"));
    assert_eq!(message, "A request with this requestId is still running");
    let expire =
        r#"UPDATE api_request SET "leaseExpiresAt" = clock_timestamp() - INTERVAL '1 second' WHERE "tenantId" = $1"#;
    host.database.execute(expire, &[&host.tenant]).await.expect("the store");
    assert_eq!(host.daily(&long).await.status, 201);
}
