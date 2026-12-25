//! A scheduler that works off a queue, and what its host does with it.

use crate::common::serve;
use crate::host::{Answer, DATABASE, Host, Roads, connect, new_database, owner, until, variables};
use axum::http::Method;
use axum::http::header::{AUTHORIZATION, HeaderName};
use serde_json::Value;
use service::api::router;
use service::scheduler::Scheduler;
use service::settings::Settings;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::task::JoinHandle;

/// A scheduler with a database of its own, so that its workers find no requests but the test's. They begin when they are
/// told to.
pub struct Replica {
    pub host: Host,
    pub scheduler: Arc<Scheduler>,
    pub variables: HashMap<String, String>,
    pub name: String,
}

impl Replica {
    /// A scheduler for the metro of Omaha with these roads, and one for Ames that has none.
    pub async fn new(name: &str, roads: &Arc<Roads>, settings: &[(&str, &str)]) -> Self {
        let down = Roads::new("no map");
        down.turn(false);
        let metros = format!("omaha={},ames={}", roads.serve().await, down.serve().await);
        let name = format!("{DATABASE}_{name}");
        let database = new_database(&name).await;
        let url = variables(&[])["JDBC_DATABASE_URL"].replace(DATABASE, &name);
        let mut variables = variables(&[("ROUTING_METRO_URLS", &metros), ("JDBC_DATABASE_URL", &url)]);
        variables.extend(settings.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())));
        let (scheduler, base) = Self::start(&variables).await;
        Self { host: Host::of(&base, database).await, scheduler, variables, name }
    }

    /// Another scheduler with the same database for the same client, and with these settings beside or instead of its own.
    pub async fn another(&self, settings: &[(&str, &str)]) -> Self {
        let mut variables = self.variables.clone();
        variables.extend(settings.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())));
        let (scheduler, base) = Self::start(&variables).await;
        Self { host: self.client(&base).await, scheduler, variables, name: self.name.clone() }
    }

    async fn start(variables: &HashMap<String, String>) -> (Arc<Scheduler>, String) {
        let settings = Settings::read(|name| variables.get(name).cloned()).map_err(|what| panic!("{what}"));
        let scheduler = Arc::new(Scheduler::new(settings.expect("settings")));
        let base = serve(router(scheduler.clone())).await.to_string();
        (scheduler, base)
    }

    /// The same client at the scheduler that is served there.
    pub async fn client(&self, base: &str) -> Host {
        self.host.at(base.into(), connect(owner().dbname(&self.name)).await)
    }

    /// Sends a request and waits for the answer, while the test goes on.
    pub async fn call(&self, request: &Value) -> JoinHandle<Answer> {
        let (host, request) = (self.client(&self.host.base).await, request.clone());
        tokio::spawn(async move { host.daily(&request).await })
    }

    /// Lets the workers begin. A request that is queued from now on may end before the host is told that it waits, and
    /// the host is told how it ended instead.
    pub fn work(&self) -> JoinHandle<()> {
        tokio::spawn(self.scheduler.clone().work())
    }

    pub async fn queue(&self, request: &Value) -> Answer {
        queue(&self.host, request).await
    }

    pub async fn ask(&self, request: &Value) -> Answer {
        self.host.call(Method::GET, &path(request), Some(&self.host.token), "").await
    }

    pub async fn cancel(&self, request: &Value) -> Answer {
        self.host.call(Method::DELETE, &path(request), Some(&self.host.token), "").await
    }

    /// Waits until a request has ended, and tells how: the status, the body and the seconds to wait.
    pub async fn end(&self, request: &Value) -> (Value, Value, Value) {
        let mut status = Value::Null;
        until(async || {
            status = self.ask(request).await.json();
            status["state"] == "COMPLETED"
        })
        .await;
        let result = &status["result"];
        (result["status"].clone(), result["body"].clone(), result["retryAfterSeconds"].clone())
    }

    /// The state of a job in the store, how often it was started and in how many seconds it may be taken.
    pub async fn job(&self, request: &Value) -> (String, i32, f64) {
        let select = r#"SELECT state, attempts, extract(epoch FROM "notBefore" - clock_timestamp())::float8
            FROM api_daily_job WHERE "tenantId" = $1 AND "requestId" = $2"#;
        let row = self.host.database.query_one(select, &[&self.host.tenant, &id(request)]).await.expect("a job");
        (row.get(0), row.get(1), row.get(2))
    }

    /// Waits until the scheduler waits for a lock that the test has on its store.
    pub async fn waits(&self) {
        let waiting =
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'";
        let database = &self.host.database;
        until(async || database.query_one(waiting, &[]).await.expect("the server").get::<_, i64>(0) == 1).await;
    }

    /// Changes a request's row in the queue, as if time had passed or a replica were gone.
    pub async fn change(&self, request: &Value, change: &str) {
        let update = format!(r#"UPDATE api_daily_job SET {change} WHERE "tenantId" = $1 AND "requestId" = $2"#);
        let changed = self.host.database.execute(&update, &[&self.host.tenant, &id(request)]).await;
        assert_eq!(changed.expect("the store"), 1);
    }

    /// Empties the queue, so that nobody takes what a test has left in it.
    pub async fn clear(&self) {
        self.host.database.batch_execute("DELETE FROM api_daily_job").await.expect("the store");
    }

    /// A number of the metrics page, or nothing when it is not there.
    pub fn number(&self, name: &str) -> Option<f64> {
        let page = self.scheduler.metrics();
        page.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix(' ')?.parse().ok())
    }

    /// Waits until this many calculations run here.
    pub async fn runs(&self, calculations: f64) {
        until(async || self.number("scheduler_admission_active") == Some(calculations)).await;
    }
}

pub async fn queue(host: &Host, request: &Value) -> Answer {
    let operation = if request["absence"].is_null() { "daily" } else { "repairs" };
    let headers = vec![
        (AUTHORIZATION, format!("Bearer {}", host.token)),
        (HeaderName::from_static("prefer"), "respond-async".into()),
    ];
    host.send(Method::POST, &format!("/api/v1/{operation}/proposals"), headers, request.to_string().into()).await
}

pub fn id(request: &Value) -> &str {
    request["requestId"].as_str().expect("an ID")
}

pub fn path(request: &Value) -> String {
    format!("/api/v1/requests/{}", id(request))
}
