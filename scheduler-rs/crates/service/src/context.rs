//! What a task works on: a call or a queued request, whose it is, and where its time goes. The lines of the log name it,
//! and the metrics add the times up.

use std::fmt::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

tokio::task_local! {
    static CURRENT: Arc<Context>;
}

/// A part of the work whose time is taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Phase {
    /// Waiting for a slot.
    Queue,
    /// Finding places and roads, in the store as well.
    Routing,
    /// The engine.
    Calculation,
    /// The store. Calls to it at the same time count one by one.
    Database,
    /// Storing the offers that a search has found, for which it keeps some of its time.
    Commit,
}

impl Phase {
    /// Every phase, in the order of the log.
    const ALL: [Self; 5] = [Self::Queue, Self::Routing, Self::Calculation, Self::Database, Self::Commit];

    /// Its name in the metrics, and with `Ms` behind it in the log.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Queue => "queue",
            Self::Routing => "routing",
            Self::Calculation => "calculation",
            Self::Database => "db",
            Self::Commit => "commit",
        }
    }
}

/// What a task works on.
#[derive(Debug, Default)]
pub struct Context {
    tenant: OnceLock<String>,
    request: OnceLock<String>,
    route: OnceLock<String>,
    nanos: [AtomicU64; Phase::ALL.len()],
    calls: AtomicU64,
    roads: AtomicU64,
    fetched: AtomicU64,
}

impl Context {
    /// The client's ID, once it is known.
    #[must_use]
    pub fn tenant(&self) -> &str {
        self.tenant.get().map_or("", String::as_str)
    }

    /// The host's ID for the request, once it is known.
    #[must_use]
    pub fn request(&self) -> &str {
        self.request.get().map_or("", String::as_str)
    }

    /// The path of the called operation as the contract writes it, if there is one.
    #[must_use]
    pub fn route(&self) -> Option<&str> {
        self.route.get().map(String::as_str)
    }

    /// Whether an answer was worked out, or at least begun.
    #[must_use]
    pub fn worked(&self) -> bool {
        self.time(Phase::Routing) > Duration::ZERO
    }

    /// How long a phase took.
    #[must_use]
    pub fn time(&self, phase: Phase) -> Duration {
        Duration::from_nanos(self.nanos[phase as usize].load(Ordering::Relaxed))
    }

    /// The phases that there are for this work, with the time of each.
    pub fn phases(&self) -> impl Iterator<Item = (Phase, Duration)> {
        let phases = Phase::ALL.into_iter().map(|phase| (phase, self.time(phase)));
        phases.filter(|(phase, time)| *phase != Phase::Commit || *time > Duration::ZERO)
    }

    /// Where the time went, as the request log of the Java scheduler tells it.
    #[must_use]
    pub fn breakdown(&self) -> String {
        let count = |number: &AtomicU64| number.load(Ordering::Relaxed);
        let (roads, fetched) = (count(&self.roads), count(&self.fetched));
        let mut text = String::new();
        for (phase, time) in self.phases() {
            let _ = write!(text, " {}Ms={}", phase.name(), time.as_millis());
        }
        let hits = roads.saturating_sub(fetched);
        let _ = write!(text, " dbCalls={} routingPairs={roads} cacheHits={hits} fetched={fetched}", count(&self.calls));
        text
    }
}

/// Does something as part of the work on this.
pub async fn within<F: Future>(context: Arc<Context>, work: F) -> F::Output {
    CURRENT.scope(context, work).await
}

/// Does something with what the current task works on, if it works on anything.
pub fn with<T>(look: impl FnOnce(&Arc<Context>) -> T) -> Option<T> {
    CURRENT.try_with(look).ok()
}

/// Notes whose work this is.
pub fn tenant(id: &str) {
    with(|context| context.tenant.set(id.into()));
}

/// Notes which request this is.
pub fn request(id: &str) {
    with(|context| context.request.set(id.into()));
}

/// Notes which operation was called.
pub fn route(path: &str) {
    with(|context| context.route.set(path.into()));
}

/// Notes that roads were needed, and how many of them had to be fetched.
pub fn roads(needed: usize, fetched: usize) {
    with(|context| {
        context.roads.fetch_add(needed as u64, Ordering::Relaxed);
        context.fetched.fetch_add(fetched as u64, Ordering::Relaxed);
    });
}

/// Takes the time of a phase until it is dropped, which it is as well when the work is given up.
#[must_use]
pub struct Timer {
    context: Option<Arc<Context>>,
    phase: Phase,
    started: Instant,
}

impl Timer {
    /// Starts now.
    pub fn start(phase: Phase) -> Self {
        let context = with(Arc::clone);
        if let (Some(context), Phase::Database) = (&context, phase) {
            context.calls.fetch_add(1, Ordering::Relaxed);
        }
        Self { context, phase, started: Instant::now() }
    }
}

impl Drop for Timer {
    fn drop(&mut self) {
        if let Some(context) = &self.context {
            // Never nothing, so that a phase that began can be told from one that did not.
            let nanos = u64::try_from(self.started.elapsed().as_nanos()).unwrap_or(u64::MAX).max(1);
            context.nanos[self.phase as usize].fetch_add(nanos, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::{sleep, timeout};

    #[tokio::test]
    async fn takes_the_time_of_each_phase() {
        let context = Arc::new(Context::default());
        let work = async {
            tenant("a client");
            request("a request");
            assert!(with(|context| !context.worked()).expect("a context"));
            roads(12, 5);
            drop(Timer::start(Phase::Database));
            let slow = async {
                let _timer = Timer::start(Phase::Routing);
                sleep(Duration::from_secs(60)).await;
            };
            assert!(timeout(Duration::from_millis(20), slow).await.is_err());
            drop(Timer::start(Phase::Database));
        };
        within(context.clone(), work).await;
        assert_eq!((context.tenant(), context.request(), context.route()), ("a client", "a request", None));
        assert!(context.worked());
        let routing = context.time(Phase::Routing).as_millis();
        assert!((15..1000).contains(&routing), "{routing}");
        let told = format!(
            " queueMs=0 routingMs={routing} calculationMs=0 dbMs=0 dbCalls=2 routingPairs=12 cacheHits=7 fetched=5"
        );
        assert_eq!(context.breakdown(), told);
        within(context.clone(), async { drop(Timer::start(Phase::Commit)) }).await;
        assert_eq!(context.breakdown(), told.replace(" dbCalls", " commitMs=0 dbCalls"));
    }

    #[test]
    fn does_not_mind_when_there_is_nothing_to_work_on() {
        tenant("a client");
        roads(1, 1);
        drop(Timer::start(Phase::Queue));
        assert_eq!(with(|_| ()), None);
    }
}
