//! The scheduler as its hosts see it: over HTTP, with a real database and with stubs of the services beside it.
//!
//! The tests need a Postgres in which they may create databases and roles, at `SCHEDULER_TEST_DATABASE_URL` or else at
//! `postgresql://postgres:test@localhost:55432/postgres`:
//!
//! ```sh
//! docker run --rm -d --name rust-scheduler-test-db -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:16
//! cargo test --workspace -- --include-ignored
//! ```

mod common;

use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{ALLOW, AUTHORIZATION, CONTENT_LENGTH, RETRY_AFTER, WWW_AUTHENTICATE};
use axum::http::{HeaderMap, Method, Request, StatusCode};
use axum::routing::{get, post};
use common::serve;
use http_body_util::{BodyExt, Full};
use hyper_util::client::legacy::Client as HttpClient;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde_json::{Value, json};
use service::api::{VERSION, router};
use service::request::digest;
use service::scheduler::Scheduler;
use service::settings::Settings;
use service::store::MIGRATIONS;
use service::time::Instant;
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;
use tokio::sync::{OnceCell, watch};
use tokio::time::{sleep, timeout};
use tokio_postgres::{Client, Config, NoTls};
use uuid::Uuid;

const DATABASE: &str = "scheduler_rust_test";
const LOGIN: &str = "scheduler_rust_test";
const DAY: i64 = 86_400;

/// The server with the tests' database, as somebody who may do everything.
fn owner() -> Config {
    let url = std::env::var("SCHEDULER_TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgresql://postgres:test@localhost:55432/postgres".into());
    url.parse().expect("a database URL")
}

async fn connect(config: &Config) -> Client {
    let (client, connection) = config.connect(NoTls).await.expect("the tests' database");
    tokio::spawn(connection);
    client
}

/// The tests' database as its owner. The first test of a run makes it: the schema with what Flyway would write down, and
/// the login that a deployment gives the scheduler.
async fn database() -> Client {
    static MADE: OnceCell<()> = OnceCell::const_new();
    let mut config = owner();
    MADE.get_or_init(async || {
        let server = connect(&config).await;
        for statement in [
            format!("DROP DATABASE IF EXISTS {DATABASE} WITH (FORCE)"),
            format!("DROP ROLE IF EXISTS {LOGIN}"),
            format!("CREATE DATABASE {DATABASE}"),
        ] {
            server.batch_execute(&statement).await.expect("a new database");
        }
        let database = connect(config.clone().dbname(DATABASE)).await;
        let history = "CREATE TABLE flyway_schema_history (installed_rank INTEGER PRIMARY KEY, version VARCHAR(50),
            checksum INTEGER, success BOOLEAN NOT NULL)";
        database.batch_execute(history).await.expect("the history");
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../scheduler-service/src/main/resources/db/migration");
        for (rank, (version, checksum)) in (1..).zip(MIGRATIONS) {
            let mut files = std::fs::read_dir(folder).expect("the migrations").map(|file| file.expect("a file").path());
            let own = |name: &str| name.starts_with(&format!("V{version}__"));
            let file = files.find(|path| path.file_name().is_some_and(|name| own(&name.to_string_lossy())));
            let migration = std::fs::read_to_string(file.expect("the migration")).expect("a text");
            database.batch_execute(&migration).await.expect("a migration that runs");
            let applied = "INSERT INTO flyway_schema_history VALUES ($1, $2, $3, TRUE)";
            database.execute(applied, &[&rank, &version, &checksum]).await.expect("a row");
        }
        let login = format!("CREATE ROLE {LOGIN} LOGIN INHERIT PASSWORD 'test'; GRANT scheduler_app TO {LOGIN}");
        database.batch_execute(&login).await.expect("the login");
    })
    .await;
    connect(config.dbname(DATABASE)).await
}

/// A routing service on which one degree is 6,000 seconds and 100 km in each direction. No road leads north of 42 degrees.
struct Roads {
    map: String,
    up: AtomicBool,
    pairs: AtomicUsize,
    token: Option<String>,
}

impl Roads {
    fn new(map: &str) -> Arc<Self> {
        Arc::new(Self { map: map.into(), up: AtomicBool::new(true), pairs: AtomicUsize::new(0), token: None })
    }

    fn asked(&self) -> usize {
        self.pairs.load(Ordering::SeqCst)
    }

    fn turn(&self, on: bool) {
        self.up.store(on, Ordering::SeqCst);
    }

    async fn serve(self: &Arc<Self>) -> String {
        let up = |roads: &Self| if roads.up.load(Ordering::SeqCst) { Ok(()) } else { Err(StatusCode::BAD_GATEWAY) };
        let health = async move |State(roads): State<Arc<Self>>| {
            up(&roads).map(|()| json!({ "ready": true, "routingIdentity": roads.map, "metros": 1 }).to_string())
        };
        let legs = async move |State(roads): State<Arc<Self>>, headers: HeaderMap, body: Bytes| {
            up(&roads)?;
            let token = headers.get(AUTHORIZATION).map(|token| token.to_str().expect("a text").to_owned());
            if token != roads.token.as_ref().map(|token| format!("Bearer {token}")) {
                return Err(StatusCode::UNAUTHORIZED);
            }
            let asked: Value = serde_json::from_slice(&body).expect("JSON");
            if asked["expectedRoutingIdentity"] != roads.map.as_str() {
                return Err(StatusCode::CONFLICT);
            }
            let pairs = asked["pairs"].as_array().expect("pairs");
            assert!((1..=256).contains(&pairs.len()));
            roads.pairs.fetch_add(pairs.len(), Ordering::SeqCst);
            let legs = pairs.iter().map(|pair| {
                let degree = |end: &str, axis: &str| pair[end][axis].as_f64().expect("a coordinate");
                let along = |axis| (degree("origin", axis) - degree("destination", axis)).abs();
                let far = along("lat") + along("lng");
                if degree("origin", "lat").max(degree("destination", "lat")) > 42.0 {
                    return json!({ "id": pair["id"], "leg": { "routable": false, "seconds": null, "meters": null } });
                }
                let leg = json!({ "routable": true, "seconds": (far * 6e3).round() as i64, "meters": (far * 1e5).round() as i64 });
                json!({ "id": pair["id"], "leg": leg })
            });
            Ok(json!({ "routingIdentity": roads.map, "pairs": legs.collect::<Vec<_>>() }).to_string())
        };
        let router = Router::new().route("/health", get(health)).route("/internal/legs", post(legs));
        serve(router.with_state(self.clone())).await.to_string()
    }
}

/// The settings that every test needs, with these beside or instead of them.
fn variables(settings: &[(&str, &str)]) -> HashMap<String, String> {
    let server = owner();
    let port = server.get_ports().first().copied().unwrap_or(5432);
    let [tokio_postgres::config::Host::Tcp(host)] = server.get_hosts() else {
        panic!("the tests reach one database over TCP")
    };
    let url = format!("jdbc:postgresql://{host}:{port}/{DATABASE}");
    let own = [
        ("JDBC_DATABASE_URL", url.as_str()),
        ("DATABASE_USER", LOGIN),
        ("DATABASE_PASSWORD", "test"),
        ("SCHEDULER_DB_POOL_SIZE", "4"),
        ("SCHEDULER_SEARCH_THREADS", "1"),
        ("SCHEDULER_REVISION", "0123abc"),
    ];
    own.iter().chain(settings).map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
}

/// A scheduler with a client of its own in the tests' database.
struct Host {
    base: String,
    token: String,
    tenant: String,
    database: Client,
    http: HttpClient<HttpConnector, Full<Bytes>>,
}

#[derive(Debug, Clone, PartialEq)]
struct Answer {
    status: u16,
    headers: HeaderMap,
    body: String,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or_else(|_| panic!("{self:?}"))
    }

    fn header(&self, name: impl axum::http::header::AsHeaderName) -> Option<&str> {
        self.headers.get(name).map(|value| value.to_str().expect("a text"))
    }

    /// Checks that this is a problem, and gives its message.
    fn problem(&self, status: u16, error: &str, retry: Option<&str>) -> String {
        assert_eq!((self.status, self.header(RETRY_AFTER)), (status, retry), "{self:?}");
        assert_eq!(self.json()["error"], error, "{self:?}");
        self.json()["message"].as_str().expect("a message").into()
    }
}

impl Host {
    /// Starts a scheduler with these settings beside those that every test needs.
    async fn start(settings: &[(&str, &str)]) -> Self {
        let variables = variables(settings);
        let settings = Settings::read(|name| variables.get(name).cloned()).map_err(|what| panic!("{what}"));
        Self::of(&serve(router(Arc::new(Scheduler::new(settings.expect("settings"))))).await.to_string()).await
    }

    /// A new client of the scheduler that is served here.
    async fn of(base: &str) -> Self {
        let (database, tenant) = (database().await, format!("client-{}", Uuid::new_v4()));
        let token = format!("wfs_{}", &format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())[..43]);
        let client = "INSERT INTO tenant (id, name) VALUES ($1, 'A client')";
        database.execute(client, &[&tenant]).await.expect("a client");
        let key = r#"INSERT INTO tenant_api_token (id, "tenantId", "tokenSha256", label) VALUES ($1, $1, $2, 'test')"#;
        database.execute(key, &[&tenant, &digest(&token)]).await.expect("a token");
        let http = HttpClient::builder(TokioExecutor::new()).build_http();
        Self { base: base.into(), token, tenant, database, http }
    }

    async fn call(&self, method: Method, path: &str, token: Option<&str>, body: impl Into<Bytes>) -> Answer {
        let mut request = Request::builder().method(method).uri(format!("{}{path}", self.base));
        if let Some(token) = token {
            request = request.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        let request = request.body(Full::new(body.into())).expect("a request");
        let answer = self.http.request(request).await.expect("an answer");
        let (status, headers) = (answer.status().as_u16(), answer.headers().clone());
        let body = answer.into_body().collect().await.expect("a body").to_bytes();
        Answer { status, headers, body: String::from_utf8(body.into()).expect("a text") }
    }

    async fn daily(&self, request: &Value) -> Answer {
        self.call(Method::POST, "/api/v1/daily/proposals", Some(&self.token), request.to_string()).await
    }

    /// The state and the stored status of a request, unless the store has forgotten it.
    async fn stored(&self, request: &Value) -> Option<(String, Option<i32>)> {
        let id = request["requestId"].as_str().expect("an ID");
        let select = r#"SELECT state, "responseStatus" FROM api_request WHERE "tenantId" = $1 AND "requestId" = $2"#;
        let row = self.database.query_opt(select, &[&self.tenant, &id]).await.expect("the store");
        row.map(|row| (row.get(0), row.get(1)))
    }
}

/// A request for the day after tomorrow in Omaha. Visits lie east and west in turn, and so does each technician's day,
/// though one technician lives on either side.
fn request(metro: &str, visits: usize, technicians: usize, search: Value) -> Value {
    let date = Instant::now().floor().div_euclid(DAY) * DAY + 2 * DAY;
    let at = |hour: i64| Instant::at(date + hour * 3600).to_string();
    let date = at(0)[..10].to_owned();
    let who = |technician: usize| format!("tech-{technician}");
    let side = |index: usize| if index % 2 == 0 { -96.1 } else { -96.0 };
    let days = (0..technicians).map(|technician| {
        let home = json!({ "lat": 41.203 + 0.01 * technician as f64, "lng": side(technician) });
        json!({
            "technicianId": who(technician), "serviceDate": date, "lastModified": "2026-10-11T21:04:17.123456Z",
            "shift": { "start": at(13), "end": at(22) }, "absences": [], "start": home, "end": home, "maxPaidMinutes": 540,
        })
    });
    let appointments = (0..visits).map(|visit| {
        let place = json!({ "lat": 41.2 + 0.007 * (visit * 7 % 11) as f64, "lng": side(visit) + 0.005 * (visit * 5 % 13) as f64 });
        json!({
            "id": format!("visit-{visit}"), "technicianId": who(visit % (2 * technicians) / 2), "serviceDate": date,
            "serviceId": "service", "durationMinutes": 30, "window": { "start": at(13), "end": at(22) },
            "location": place, "sequence": visit, "plannedStart": at(14),
        })
    });
    let mut policy = json!({
        "fairnessBudget": "0.02", "dailySearch": "TABU_KOPT", "costSearchSeconds": 5, "fairnessSearchSeconds": 0,
        "bookingDeadlineMs": 5000, "regularWindowThreshold": 2,
    });
    policy.as_object_mut().expect("an object").extend(search.as_object().expect("an object").clone());
    json!({
        "requestId": Uuid::new_v4().to_string(), "serviceDate": date,
        "snapshot": {
            "metroId": metro, "timeZone": "America/Chicago", "policy": policy,
            "rates": { "regularHourly": "20", "overtimeHourly": "30", "mileagePerMile": "0.67", "travelBufferPct": "0.2", "travelBufferMinutes": 2 },
            "technicians": (0..technicians).map(|technician| json!({ "id": who(technician), "qualifications": ["service"] })).collect::<Vec<_>>(),
            "technicianDays": days.collect::<Vec<_>>(), "appointments": appointments.collect::<Vec<_>>(),
        },
    })
}

/// A small day, which is solved at once.
fn small(metro: &str) -> Value {
    request(metro, 6, 2, json!({}))
}

/// A day that takes the search a second at least, though it may take far longer.
fn large(metro: &str) -> Value {
    request(metro, 40, 5, json!({ "costSearchSeconds": 20, "unimprovedSearchSeconds": 1 }))
}

/// Waits for something that has to happen soon.
async fn until(mut happened: impl AsyncFnMut() -> bool) {
    let wait = async {
        while !happened().await {
            sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(Duration::from_secs(30), wait).await.expect("this has to happen within 30 seconds");
}

/// The same request under another ID.
fn renamed(request: &Value) -> Value {
    let mut request = request.clone();
    request["requestId"] = Uuid::new_v4().to_string().into();
    request
}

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
        let host = Host::of(&host.base).await;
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
    let wanted = ["PROPOSED", "omaha", "America/Chicago", date.as_str().expect("a date"), &roads.map];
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
        host.database.execute(age, &[&roads.map, &f64::from(days)]).await.expect("the store")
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
            "320 appointments on 2 technician-days are more than one request can have",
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

/// Carries connections to the tests' database, until it is cut and once it is mended.
async fn cable() -> (SocketAddr, watch::Sender<bool>) {
    let server = owner();
    let port = server.get_ports().first().copied().unwrap_or(5432);
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.expect("a free port");
    let address = listener.local_addr().expect("a bound port");
    let (switch, whole) = watch::channel(true);
    tokio::spawn(async move {
        while let Ok((mut near, _)) = listener.accept().await {
            let mut whole = whole.clone();
            tokio::spawn(async move {
                if !*whole.borrow() {
                    return;
                }
                let mut far = TcpStream::connect(("localhost", port)).await.expect("the tests' database");
                tokio::select! {
                    _ = tokio::io::copy_bidirectional(&mut near, &mut far) => {}
                    _ = whole.wait_for(|whole| !whole) => {}
                }
            });
        }
    });
    (address, switch)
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

#[cfg(unix)]
#[tokio::test]
#[ignore = "needs a database"]
async fn ends_when_told_to_but_first_what_it_has_begun() {
    let program = env!("CARGO_BIN_EXE_scheduler");
    let wrong = Command::new(program).env("SERVER_PORT", "all").output().await.expect("the program");
    assert_eq!(wrong.status.code(), Some(1));
    let said = String::from_utf8(wrong.stdout).expect("a text");
    assert!(said.ends_with("ERROR SERVER_PORT must be a whole number from 0 to 65535 and is all\n"), "{said}");

    let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
    let port =
        TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.expect("a port").local_addr().expect("its number").port();
    let (metros, port) = (format!("omaha={}", roads.serve().await), port.to_string());
    let host = Arc::new(Host::of(&format!("http://127.0.0.1:{port}")).await);
    let settings = variables(&[("ROUTING_METRO_URLS", &metros), ("SERVER_PORT", &port)]);
    let mut running = Command::new(program).envs(settings).kill_on_drop(true).spawn().expect("the program");
    until(async || TcpStream::connect(host.base.trim_start_matches("http://")).await.is_ok()).await;
    assert_eq!(host.call(Method::GET, "/health", None, "").await.status, 200);
    let call = tokio::spawn({
        let host = host.clone();
        async move { host.daily(&large("omaha")).await }
    });
    until(async || roads.asked() > 0).await;
    let id = running.id().expect("a running program").to_string();
    assert!(Command::new("kill").args(["-TERM", &id]).status().await.expect("a signal").success());
    let ended = timeout(Duration::from_secs(30), running.wait()).await.expect("an end").expect("a status");
    assert!(ended.success(), "{ended}");
    assert_eq!(call.await.expect("no panic").status, 201);
}
