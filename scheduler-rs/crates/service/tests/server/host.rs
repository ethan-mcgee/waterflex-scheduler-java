//! What the tests of the server have in common: a database, stubs of the services beside the scheduler, and its host.

use crate::common::serve;
use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{AUTHORIZATION, RETRY_AFTER};
use axum::http::{HeaderMap, HeaderName, Method, Request, StatusCode};
use axum::routing::{get, post};
use http_body_util::{BodyExt, Full};
use hyper_util::client::legacy::Client as HttpClient;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde_json::{Value, json};
use service::api::router;
use service::request::digest;
use service::scheduler::Scheduler;
use service::settings::Settings;
use service::store::MIGRATIONS;
use service::time::Instant;
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OnceCell, watch};
use tokio::time::{sleep, timeout};
use tokio_postgres::{Client, Config, NoTls};
use uuid::Uuid;

pub const DATABASE: &str = "scheduler_rust_test";
pub const LOGIN: &str = "scheduler_rust_test";
pub const DAY: i64 = 86_400;

/// The server with the tests' database, as somebody who may do everything.
pub fn owner() -> Config {
    let url = std::env::var("SCHEDULER_TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgresql://postgres:test@localhost:55432/postgres".into());
    url.parse().expect("a database URL")
}

pub async fn connect(config: &Config) -> Client {
    let (client, connection) = config.connect(NoTls).await.expect("the tests' database");
    tokio::spawn(connection);
    client
}

/// Makes a database of this name that has the schema, and connects to it as its owner.
pub async fn new_database(name: &str) -> Client {
    static TEMPLATE: OnceCell<String> = OnceCell::const_new();
    let template = TEMPLATE.get_or_init(template).await;
    let server = connect(&owner()).await;
    for statement in
        [format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)"), format!("CREATE DATABASE {name} TEMPLATE {template}")]
    {
        server.batch_execute(&statement).await.expect("a new database");
    }
    connect(owner().dbname(name)).await
}

/// Makes the database that all others are copies of: the schema with what Flyway would write down, and the login that a
/// deployment gives the scheduler. Nobody may be connected to it while it is copied.
async fn template() -> String {
    let (server, template) = (connect(&owner()).await, format!("{DATABASE}_template"));
    let old = "SELECT datname::text FROM pg_database WHERE starts_with(datname, $1)";
    for row in server.query(old, &[&DATABASE]).await.expect("the databases of the last run") {
        let drop = format!("DROP DATABASE {} WITH (FORCE)", row.get::<_, &str>(0));
        server.batch_execute(&drop).await.expect("no database of the last run");
    }
    for statement in [format!("DROP ROLE IF EXISTS {LOGIN}"), format!("CREATE DATABASE {template}")] {
        server.batch_execute(&statement).await.expect("a new database");
    }
    let database = connect(owner().dbname(&template)).await;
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
    template
}

/// The database that tests share as long as nobody works off its queue.
pub async fn database() -> Client {
    static MADE: OnceCell<()> = OnceCell::const_new();
    MADE.get_or_init(async || drop(new_database(DATABASE).await)).await;
    connect(owner().dbname(DATABASE)).await
}

/// A routing service on which one degree is 6,000 seconds and 100 km in each direction. No road leads north of 42 degrees.
pub struct Roads {
    map: Mutex<String>,
    /// The map that comes after the next answer with roads.
    next: Mutex<Option<String>>,
    up: AtomicBool,
    lost: AtomicBool,
    held: watch::Sender<bool>,
    pairs: AtomicUsize,
    paths: AtomicUsize,
    pub token: Option<String>,
}

/// The seconds and meters from one place to another, if there is a road.
fn road(from: &Value, to: &Value) -> Option<(i64, i64)> {
    let degree = |place: &Value, axis: &str| place[axis].as_f64().expect("a coordinate");
    let along = |axis| (degree(from, axis) - degree(to, axis)).abs();
    let far = along("lat") + along("lng");
    let north = degree(from, "lat").max(degree(to, "lat"));
    (north <= 42.0).then(|| ((far * 6e3).round() as i64, (far * 1e5).round() as i64))
}

impl Roads {
    pub fn new(map: &str) -> Arc<Self> {
        let (up, lost, held) = (AtomicBool::new(true), AtomicBool::new(false), watch::Sender::new(false));
        let (pairs, paths) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let (map, next) = (Mutex::new(map.into()), Mutex::default());
        Arc::new(Self { map, next, up, lost, held, pairs, paths, token: None })
    }

    pub fn map(&self) -> String {
        self.map.lock().expect("no panic").clone()
    }

    /// Answers once more with roads of this map, and from then on with those of that one.
    pub fn change(&self, map: &str) {
        *self.next.lock().expect("no panic") = Some(map.into());
    }

    /// How many roads were asked for.
    pub fn asked(&self) -> usize {
        self.pairs.load(Ordering::SeqCst)
    }

    /// How many times roads were drawn.
    pub fn drawn(&self) -> usize {
        self.paths.load(Ordering::SeqCst)
    }

    pub fn turn(&self, on: bool) {
        self.up.store(on, Ordering::SeqCst);
    }

    /// Fails whenever it is asked for roads, though it says that it is well.
    pub fn lose(&self, on: bool) {
        self.lost.store(on, Ordering::SeqCst);
    }

    /// Holds the roads back that are asked for, until it does not any more.
    pub fn hold(&self, on: bool) {
        self.held.send_replace(on);
    }

    fn up(&self) -> Result<(), StatusCode> {
        if self.up.load(Ordering::SeqCst) { Ok(()) } else { Err(StatusCode::BAD_GATEWAY) }
    }

    /// Reads a request for roads on this map that has the token.
    fn read(&self, headers: &HeaderMap, body: &Bytes) -> Result<Value, StatusCode> {
        self.up()?;
        let token = headers.get(AUTHORIZATION).map(|token| token.to_str().expect("a text").to_owned());
        if token != self.token.as_ref().map(|token| format!("Bearer {token}")) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let asked: Value = serde_json::from_slice(body).expect("JSON");
        if asked["expectedRoutingIdentity"] == self.map() { Ok(asked) } else { Err(StatusCode::CONFLICT) }
    }

    pub async fn serve(self: &Arc<Self>) -> String {
        let health = async move |State(roads): State<Arc<Self>>| {
            roads.up().map(|()| json!({ "ready": true, "routingIdentity": roads.map(), "metros": 1 }).to_string())
        };
        let legs = async move |State(roads): State<Arc<Self>>, headers: HeaderMap, body: Bytes| {
            let asked = roads.read(&headers, &body)?;
            let pairs = asked["pairs"].as_array().expect("pairs");
            assert!((1..=256).contains(&pairs.len()));
            drop(roads.held.subscribe().wait_for(|held| !held).await);
            if roads.lost.load(Ordering::SeqCst) {
                return Err(StatusCode::INTERNAL_SERVER_ERROR);
            }
            roads.pairs.fetch_add(pairs.len(), Ordering::SeqCst);
            let legs = pairs.iter().map(|pair| {
                let (seconds, meters) = road(&pair["origin"], &pair["destination"]).unzip();
                json!({ "id": pair["id"], "leg": { "routable": seconds.is_some(), "seconds": seconds, "meters": meters } })
            });
            let answer = json!({ "routingIdentity": roads.map(), "pairs": legs.collect::<Vec<_>>() });
            if let Some(next) = roads.next.lock().expect("no panic").take() {
                *roads.map.lock().expect("no panic") = next;
            }
            Ok::<_, StatusCode>(answer.to_string())
        };
        // A straight line for each road.
        let route = async move |State(roads): State<Arc<Self>>, headers: HeaderMap, body: Bytes| {
            let asked = roads.read(&headers, &body)?;
            let points = asked["points"].as_array().expect("points");
            assert!((2..=65).contains(&points.len()));
            roads.paths.fetch_add(1, Ordering::SeqCst);
            let legs = points.windows(2).map(|ends| {
                let (seconds, meters) = road(&ends[0], &ends[1])?;
                let line = [0, 1].map(|end| [&ends[end]["lng"], &ends[end]["lat"]]);
                let geometry = json!({ "type": "LineString", "coordinates": line });
                Some(json!({ "seconds": seconds, "meters": meters, "geometry": geometry }))
            });
            let legs: Vec<Value> = legs.collect::<Option<_>>().ok_or(StatusCode::UNPROCESSABLE_ENTITY)?;
            Ok::<_, StatusCode>(json!({ "routingIdentity": roads.map(), "legs": legs }).to_string())
        };
        let router = Router::new().route("/health", get(health));
        let router = router.route("/internal/legs", post(legs)).route("/internal/route", post(route));
        serve(router.with_state(self.clone())).await.to_string()
    }
}

/// The settings that every test needs, with these beside or instead of them.
pub fn variables(settings: &[(&str, &str)]) -> HashMap<String, String> {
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
        ("SCHEDULER_RETENTION_DAYS", "90"),
    ];
    own.iter().chain(settings).map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
}

/// A scheduler with a client of its own in the tests' database.
pub struct Host {
    pub base: String,
    pub token: String,
    pub tenant: String,
    pub database: Client,
    http: HttpClient<HttpConnector, Full<Bytes>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: String,
}

impl Answer {
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or_else(|_| panic!("{self:?}"))
    }

    pub fn header(&self, name: impl axum::http::header::AsHeaderName) -> Option<&str> {
        self.headers.get(name).map(|value| value.to_str().expect("a text"))
    }

    /// Checks that this is a problem, and gives its message.
    pub fn problem(&self, status: u16, error: &str, retry: Option<&str>) -> String {
        assert_eq!((self.status, self.header(RETRY_AFTER)), (status, retry), "{self:?}");
        assert_eq!(self.json()["error"], error, "{self:?}");
        self.json()["message"].as_str().expect("a message").into()
    }
}

impl Host {
    /// Starts a scheduler with these settings beside those that every test needs.
    pub async fn start(settings: &[(&str, &str)]) -> Self {
        let variables = variables(settings);
        let settings = Settings::read(|name| variables.get(name).cloned()).map_err(|what| panic!("{what}"));
        let scheduler = Arc::new(Scheduler::new(settings.expect("settings")));
        Self::of(&serve(router(scheduler)).await.to_string(), database().await).await
    }

    /// A new client of the scheduler that is served here and has this database.
    pub async fn of(base: &str, database: Client) -> Self {
        let tenant = format!("client-{}", Uuid::new_v4());
        let token = format!("wfs_{}", &format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())[..43]);
        let client = "INSERT INTO tenant (id, name) VALUES ($1, 'A client')";
        database.execute(client, &[&tenant]).await.expect("a client");
        let key = r#"INSERT INTO tenant_api_token (id, "tenantId", "tokenSha256", label) VALUES ($1, $1, $2, 'test')"#;
        database.execute(key, &[&tenant, &digest(&token)]).await.expect("a token");
        let http = HttpClient::builder(TokioExecutor::new()).build_http();
        Self { base: base.into(), token, tenant, database, http }
    }

    /// The same client, but of the scheduler that is served there.
    pub fn at(&self, base: String, database: Client) -> Self {
        let (token, tenant, http) = (self.token.clone(), self.tenant.clone(), self.http.clone());
        Self { base, token, tenant, database, http }
    }

    pub async fn call(&self, method: Method, path: &str, token: Option<&str>, body: impl Into<Bytes>) -> Answer {
        let token = token.map(|token| (AUTHORIZATION, format!("Bearer {token}")));
        self.send(method, path, token.into_iter().collect(), body.into()).await
    }

    pub async fn send(&self, method: Method, path: &str, headers: Vec<(HeaderName, String)>, body: Bytes) -> Answer {
        let mut request = Request::builder().method(method).uri(format!("{}{path}", self.base));
        for (name, value) in headers {
            request = request.header(name, value);
        }
        let request = request.body(Full::new(body)).expect("a request");
        let answer = self.http.request(request).await.expect("an answer");
        let (status, headers) = (answer.status().as_u16(), answer.headers().clone());
        let body = answer.into_body().collect().await.expect("a body").to_bytes();
        Answer { status, headers, body: String::from_utf8(body.into()).expect("a text") }
    }

    pub async fn daily(&self, request: &Value) -> Answer {
        self.call(Method::POST, "/api/v1/daily/proposals", Some(&self.token), request.to_string()).await
    }

    /// The state and the stored status of a request, unless the store has forgotten it.
    pub async fn stored(&self, request: &Value) -> Option<(String, Option<i32>)> {
        let id = request["requestId"].as_str().expect("an ID");
        let select = r#"SELECT state, "responseStatus" FROM api_request WHERE "tenantId" = $1 AND "requestId" = $2"#;
        let row = self.database.query_opt(select, &[&self.tenant, &id]).await.expect("the store");
        row.map(|row| (row.get(0), row.get(1)))
    }
}

/// A request for the day after tomorrow in Omaha. Visits lie east and west in turn, and so does each technician's day,
/// though one technician lives on either side.
pub fn request(metro: &str, visits: usize, technicians: usize, search: Value) -> Value {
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
pub fn small(metro: &str) -> Value {
    request(metro, 6, 2, json!({}))
}

/// A day that takes the search a second at least, though it may take far longer.
pub fn large(metro: &str) -> Value {
    request(metro, 40, 5, json!({ "costSearchSeconds": 20, "unimprovedSearchSeconds": 1 }))
}

/// A day that keeps the search busy for a minute unless somebody stops it.
pub fn endless(metro: &str) -> Value {
    request(metro, 90, 9, json!({ "costSearchSeconds": 60 }))
}

/// Waits for something that has to happen soon.
pub async fn until(mut happened: impl AsyncFnMut() -> bool) {
    let wait = async {
        while !happened().await {
            sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(Duration::from_secs(30), wait).await.expect("this has to happen within 30 seconds");
}

/// The same request under another ID.
pub fn renamed(request: &Value) -> Value {
    let mut request = request.clone();
    request["requestId"] = Uuid::new_v4().to_string().into();
    request
}

/// Carries connections to the tests' database, until it is cut and once it is mended.
pub async fn cable() -> (SocketAddr, watch::Sender<bool>) {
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
