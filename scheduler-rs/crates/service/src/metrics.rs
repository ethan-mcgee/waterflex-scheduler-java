//! Numbers about the scheduler, in the text format of Prometheus and under the names that the Java scheduler gives them,
//! so that one dashboard shows both.

use crate::context::{Context, Phase};
use crate::scheduler::Scheduler;
use axum::http::{Method, StatusCode};
use std::collections::BTreeMap;
use std::fmt::{Display, Write};
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

/// The upper limits of the histograms' buckets, in seconds.
const LIMITS: [f64; 16] =
    [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0];

/// A number that only grows.
#[derive(Debug, Default)]
pub struct Counter(AtomicU64);

impl Counter {
    /// Counts this many more.
    pub fn add(&self, more: usize) {
        self.0.fetch_add(more as u64, Ordering::Relaxed);
    }

    /// How many it has counted.
    #[must_use]
    pub fn count(&self) -> u64 {
        self.0.load(Ordering::Relaxed)
    }
}

/// What is counted while the scheduler works.
#[derive(Debug, Default)]
pub struct Metrics {
    /// Requests that were refused because they would have had to wait for too long.
    pub refused: Counter,
    /// Requests that the host cancelled while they were worked on here.
    pub cancelled: Counter,
    /// Searches for offers that left out their second pass because others were waiting.
    pub shed: Counter,
    /// Queued requests that were started here.
    pub started: Counter,
    /// Queued requests that had waited for too long.
    pub expired: Counter,
    /// Queued requests that wait for another try because the store or the scheduler failed.
    pub failed: Counter,
    /// Rows that were deleted from the store because of their age.
    pub deleted: Counter,
    calls: Mutex<BTreeMap<Call, Times>>,
    phases: Mutex<BTreeMap<(String, Phase), Times>>,
}

/// Calls that are counted together.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Call {
    route: String,
    method: &'static str,
    status: u16,
}

/// How long something took each time.
#[derive(Debug, Default)]
struct Times {
    /// How many fall below each of the [limits](LIMITS) and not below the one before.
    buckets: [u64; LIMITS.len()],
    count: u64,
    seconds: f64,
}

impl Times {
    fn add(&mut self, time: Duration) {
        let seconds = time.as_secs_f64();
        if let Some(bucket) = LIMITS.iter().position(|limit| seconds <= *limit) {
            self.buckets[bucket] += 1;
        }
        self.count += 1;
        self.seconds += seconds;
    }
}

impl Metrics {
    /// Counts a call that was answered.
    pub fn answered(&self, method: &Method, route: Option<&str>, status: StatusCode, time: Duration) {
        // Anybody can send any path and any method, so those that the scheduler does not know count together.
        let known = [Method::GET, Method::POST, Method::DELETE].into_iter().find(|known| known == method);
        let method = match known {
            Some(Method::GET) => "GET",
            Some(Method::POST) => "POST",
            Some(_) => "DELETE",
            None => "OTHER",
        };
        let call = Call { route: route.unwrap_or("UNKNOWN").into(), method, status: status.as_u16() };
        look(&self.calls).entry(call).or_default().add(time);
    }

    /// Counts where the time went for a request that was worked on.
    pub fn worked(&self, operation: &str, context: &Context) {
        let mut phases = look(&self.phases);
        for (phase, time) in context.phases() {
            phases.entry((operation.into(), phase)).or_default().add(time);
        }
    }
}

impl Scheduler {
    /// Every number there is.
    #[must_use]
    pub fn metrics(&self) -> String {
        let (mut page, metrics) = (Page::default(), &self.metrics);
        page.one(
            "scheduler_replica_info",
            "gauge",
            "What this replica does; always 1.",
            &[("role", self.role.name())],
            1,
        );
        let ((running, waiting), (booking, queued)) = (self.admission.load(), self.bookings.load());
        let limit = self.admission.slots();
        for (name, help, value) in [
            ("scheduler_admission_background_limit", "Calculations that this replica runs at once.", limit),
            ("scheduler_admission_active", "Calculations and bookings that run now.", running + booking),
            ("scheduler_admission_queued", "Calculations and bookings that wait for a slot now.", waiting + queued),
        ] {
            page.one(name, "gauge", help, &[], value);
        }
        for (name, help, counter) in [
            (
                "scheduler_admission_rejections_total",
                "Requests refused because those ahead of them would not have finished in time.",
                &metrics.refused,
            ),
            (
                "scheduler_requests_cancelled_total",
                "Requests that the host cancelled while they were worked on.",
                &metrics.cancelled,
            ),
            (
                "scheduler_booking_refinement_shed_total",
                "Searches for offers that left out their second pass because others were waiting.",
                &metrics.shed,
            ),
            ("scheduler_daily_queue_started_total", "Queued requests started here.", &metrics.started),
            (
                "scheduler_daily_queue_expired_total",
                "Queued requests that waited for too long and ended without a start.",
                &metrics.expired,
            ),
            (
                "scheduler_daily_queue_failed_total",
                "Queued requests that failed here and wait for another try.",
                &metrics.failed,
            ),
            ("scheduler_retention_deleted_total", "Rows of the store deleted because of their age.", &metrics.deleted),
        ] {
            page.one(name, "counter", help, &[], counter.count());
        }
        let metros: Vec<_> = self.roads.metros().map(|(metro, service)| (metro, service.asked())).collect();
        for (name, help, which) in [
            ("scheduler_routing_leg_requests_total", "Calls to the routing service for roads.", 0),
            ("scheduler_routing_pairs_total", "Roads fetched from the routing service.", 1),
            ("scheduler_routing_identity_requests_total", "Calls to the routing service for its map's identity.", 2),
        ] {
            page.about(name, "counter", help);
            for (metro, asked) in &metros {
                page.sample(name, &[("metro", metro)], asked[which]);
            }
        }

        let name = "http_server_requests_seconds";
        page.about(name, "summary", "Calls by operation and status, with the time that they took.");
        for (call, times) in &*look(&metrics.calls) {
            let outcome = match call.status {
                200..300 => "SUCCESS",
                400..500 => "CLIENT_ERROR",
                _ => "SERVER_ERROR",
            };
            let status = call.status.to_string();
            let labels = [("method", call.method), ("outcome", outcome), ("status", &status), ("uri", &call.route)];
            page.sample(&format!("{name}_count"), &labels, times.count);
            page.sample(&format!("{name}_sum"), &labels, times.seconds);
        }
        let name = "scheduler_request_phase_seconds";
        page.about(name, "histogram", "Where the time of the requests went that were worked on.");
        for ((operation, phase), times) in &*look(&metrics.phases) {
            let labels = [("operation", operation.as_str()), ("phase", phase.name())];
            let mut below = 0;
            for (limit, count) in LIMITS.iter().zip(times.buckets) {
                below += count;
                let limit = limit.to_string();
                page.sample(&format!("{name}_bucket"), &[labels[0], labels[1], ("le", &limit)], below);
            }
            page.sample(&format!("{name}_bucket"), &[labels[0], labels[1], ("le", "+Inf")], times.count);
            page.sample(&format!("{name}_count"), &labels, times.count);
            page.sample(&format!("{name}_sum"), &labels, times.seconds);
        }

        // Only Linux tells these in files.
        let own = |file| fs::read_to_string(format!("/proc/self/{file}")).ok();
        if let Some(bytes) = own("status").as_deref().and_then(resident) {
            let help = "Memory that the process holds.";
            page.one("process_resident_memory_bytes", "gauge", help, &[], bytes);
        }
        if let Some(seconds) = own("stat").as_deref().and_then(processor) {
            let help = "Processor time that the process has used.";
            page.one("process_cpu_seconds_total", "counter", help, &[], seconds);
        }
        page.0
    }
}

/// The memory in bytes that `/proc/self/status` tells of.
fn resident(status: &str) -> Option<u64> {
    let line = status.lines().find_map(|line| line.strip_prefix("VmRSS:"))?;
    Some(line.trim().strip_suffix(" kB")?.parse::<u64>().ok()? * 1024)
}

/// The processor time in seconds that `/proc/self/stat` tells of, where it stands in hundredths.
fn processor(stat: &str) -> Option<f64> {
    // The program's name comes second and may have anything in it but another closing parenthesis at the end.
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace().skip(11);
    let mut ticks = || fields.next()?.parse::<u32>().ok().map(f64::from);
    Some((ticks()? + ticks()?) / 100.0)
}

/// Text in the format of Prometheus.
#[derive(Default)]
struct Page(String);

impl Page {
    fn about(&mut self, name: &str, kind: &str, help: &str) {
        let _ = writeln!(self.0, "# HELP {name} {help}\n# TYPE {name} {kind}");
    }

    fn sample(&mut self, name: &str, labels: &[(&str, &str)], value: impl Display) {
        self.0 += name;
        for (at, (label, text)) in labels.iter().enumerate() {
            let text = text.replace('\\', r"\\").replace('"', r#"\""#).replace('\n', r"\n");
            let _ = write!(self.0, r#"{}{label}="{text}""#, if at == 0 { '{' } else { ',' });
        }
        let _ = writeln!(self.0, "{} {value}", if labels.is_empty() { "" } else { "}" });
    }

    fn one(&mut self, name: &str, kind: &str, help: &str, labels: &[(&str, &str)], value: impl Display) {
        self.about(name, kind, help);
        self.sample(name, labels, value);
    }
}

fn look<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().expect("no panic with the lock")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_samples_as_prometheus_reads_them() {
        let mut page = Page::default();
        page.one("a_total", "counter", "About a.", &[], 3);
        page.one("b", "gauge", "About b.", &[("x", "1"), ("y", "a \"b\" \\ c\nd")], 0.25);
        let wanted = "# HELP a_total About a.\n# TYPE a_total counter\na_total 3\n# HELP b About b.\n# TYPE b gauge\n\
            b{x=\"1\",y=\"a \\\"b\\\" \\\\ c\\nd\"} 0.25\n";
        assert_eq!(page.0, wanted);
    }

    #[test]
    fn sorts_times_into_buckets() {
        let mut times = Times::default();
        for millis in [0, 1, 2, 3, 20_000, 200_000] {
            times.add(Duration::from_millis(millis));
        }
        assert_eq!((times.buckets[..4].to_vec(), times.buckets[13], times.count), (vec![2, 1, 1, 0], 1, 6));
        assert!((times.seconds - 220.006).abs() < 1e-9);
    }

    #[test]
    fn counts_unknown_calls_together() {
        let metrics = Metrics::default();
        let strange = Method::from_bytes(b"STRANGE").expect("a method");
        for method in [Method::PUT, strange, Method::GET] {
            metrics.answered(&method, None, StatusCode::NOT_FOUND, Duration::ZERO);
        }
        let calls = look(&metrics.calls);
        let calls: Vec<(&str, &str, u64)> =
            calls.iter().map(|(call, times)| (call.route.as_str(), call.method, times.count)).collect();
        assert_eq!(calls, [("UNKNOWN", "GET", 1), ("UNKNOWN", "OTHER", 2)]);
    }

    #[test]
    fn reads_what_linux_tells_of_the_process() {
        let status = "Name:\tscheduler\nVmHWM:\t   20000 kB\nVmRSS:\t    8192 kB\nThreads:\t4\n";
        assert_eq!((resident(status), resident("Name:\tscheduler\n")), (Some(8_388_608), None));
        let stat = "17 (a (b) c) S 1 17 17 0 -1 4194560 1500 0 3 0 250 50 0 0 20 0 9 0 12345 1000000 2048 1 1";
        assert_eq!((processor(stat), processor("17 (a) S 1")), (Some(3.0), None));
    }
}
