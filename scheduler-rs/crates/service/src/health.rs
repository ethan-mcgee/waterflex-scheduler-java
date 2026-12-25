//! Whether the scheduler can work. A load balancer sends calls to a replica only while all that a calculation needs is up.

use crate::log;
use crate::scheduler::Scheduler;
use crate::store::Failure;
use futures_util::future::{BoxFuture, join_all};
use futures_util::{FutureExt, TryFutureExt};
use serde::Serialize;
use std::collections::BTreeMap;
use std::time::Duration;
use tokio::time::timeout;

/// How long each check may take. They run at the same time.
const PATIENCE: Duration = Duration::from_secs(1);

/// A check, which ends with a detail worth showing or with why the component is down.
type Check<'a> = BoxFuture<'a, Result<Option<String>, String>>;

/// What the scheduler says of itself.
#[derive(Debug, Serialize)]
pub struct Health {
    status: &'static str,
    role: &'static str,
    release: String,
    revision: String,
    components: BTreeMap<String, Component>,
}

/// Something that a calculation needs.
#[derive(Debug, Serialize)]
struct Component {
    status: &'static str,
    /// The identity of a routing service's map, or why the component is down.
    detail: Option<String>,
}

impl Health {
    /// Whether everything is up.
    #[must_use]
    pub fn sound(&self) -> bool {
        self.status == "ok"
    }
}

impl Scheduler {
    /// Checks everything that a calculation needs.
    pub async fn health(&self) -> Health {
        // A detail is for everybody to see, so it never has the words of the database.
        let unasked = |failure: Failure| {
            log::warn(format_args!("The database check failed: {failure}"));
            "failed".to_owned()
        };
        let migrated = async move {
            let missing = self.store.missing().await.map_err(unasked)?;
            missing.map_or(Ok(None), |version| Err(format!("migration {version} is missing or was changed")))
        };
        let mut checks: Vec<(String, Check)> = vec![
            ("database".into(), self.store.ready().map_ok(|()| None).map_err(unasked).boxed()),
            ("schema".into(), migrated.boxed()),
        ];
        for (id, metro) in self.roads.metros() {
            let map = self.roads.map(metro).map_err(|why| why.to_string()).map_ok(|map| match metro.replicas() {
                (1, _) => Some(map),
                (all, up) => Some(format!("{map} ({up} of {all} replicas)")),
            });
            checks.push((format!("routing:{id}"), map.boxed()));
        }
        if let Some(ready) = self.places.ready() {
            checks.push(("geocoding".into(), ready.map_ok(|()| None).map_err(|why| why.to_string()).boxed()));
        }
        let components = checks.into_iter().map(|(name, check)| async move {
            let late = || Err(format!("no answer within {} ms", PATIENCE.as_millis()));
            let component = match timeout(PATIENCE, check).await.unwrap_or_else(|_| late()) {
                Ok(detail) => Component { status: "up", detail },
                Err(why) => {
                    log::warn(format_args!("{name} is down: {why}"));
                    Component { status: "down", detail: Some(why) }
                }
            };
            (name, component)
        });
        let components: BTreeMap<String, Component> = join_all(components).await.into_iter().collect();
        let up = components.values().all(|component| component.status == "up");
        Health {
            status: if up { "ok" } else { "degraded" },
            role: self.role.name(),
            release: self.release.clone(),
            revision: self.revision.clone(),
            components,
        }
    }
}
