//! Lines on standard output about what the scheduler does and what goes wrong. Each names the client and the request that
//! it is about, as [the task](crate::context) knows them.

use crate::context;
use crate::json;
use crate::time::Instant;
use serde::Serialize;
use std::fmt::Display;
use std::io::{Write, stdout};
use std::sync::atomic::{AtomicBool, Ordering};

static STRUCTURED: AtomicBool = AtomicBool::new(false);

/// Writes every line from now on as JSON in the names of the Elastic Common Schema.
pub fn structured() {
    STRUCTURED.store(true, Ordering::Relaxed);
}

/// Tells what happens.
pub fn info(what: impl Display) {
    line("INFO", &what);
}

/// Tells of something that failed and can go better next time.
pub fn warn(what: impl Display) {
    line("WARN", &what);
}

/// Tells of something that has to be repaired.
pub fn error(what: impl Display) {
    line("ERROR", &what);
}

fn line(level: &str, what: &dyn Display) {
    let form = if STRUCTURED.load(Ordering::Relaxed) { json_line } else { plain_line };
    let (now, what) = (Instant::now().milliseconds(), what.to_string());
    let about = |tenant: &str, request: &str| form(&now, level, tenant, request, &what);
    let line = context::with(|context| about(context.tenant(), context.request())).unwrap_or_else(|| about("", ""));
    // There is nobody to tell that nobody reads this.
    let _ = writeln!(stdout(), "{line}");
}

fn plain_line(now: &str, level: &str, tenant: &str, request: &str, what: &str) -> String {
    let what = what.replace(char::is_control, " ");
    format!("{now} {level:>5} [tenant={tenant} request={request}] {what}")
}

fn json_line(now: &str, level: &str, tenant: &str, request: &str, what: &str) -> String {
    #[derive(Serialize)]
    struct Line<'a> {
        #[serde(rename = "@timestamp")]
        timestamp: &'a str,
        log: Level<'a>,
        message: &'a str,
        #[serde(skip_serializing_if = "str::is_empty")]
        tenant: &'a str,
        #[serde(rename = "requestId", skip_serializing_if = "str::is_empty")]
        request: &'a str,
        ecs: Schema,
    }
    #[derive(Serialize)]
    struct Level<'a> {
        level: &'a str,
    }
    #[derive(Serialize)]
    struct Schema {
        version: &'static str,
    }
    let (log, ecs) = (Level { level }, Schema { version: "8.11" });
    json::write(&Line { timestamp: now, log, message: what, tenant, request, ecs })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_line_in_either_form() {
        let now = "2026-10-12T13:24:00.000Z";
        assert_eq!(
            plain_line(now, "INFO", "a", "b", "One\nline of \"text\""),
            r#"2026-10-12T13:24:00.000Z  INFO [tenant=a request=b] One line of "text""#
        );
        assert_eq!(plain_line(now, "ERROR", "", "", "x"), format!("{now} ERROR [tenant= request=] x"));
        assert_eq!(
            json_line(now, "INFO", "a", "b", "One\nline of \"text\""),
            r#"{"@timestamp":"2026-10-12T13:24:00.000Z","log":{"level":"INFO"},"message":"One\nline of \"text\"","tenant":"a","requestId":"b","ecs":{"version":"8.11"}}"#
        );
        assert_eq!(
            json_line(now, "WARN", "", "", "x"),
            r#"{"@timestamp":"2026-10-12T13:24:00.000Z","log":{"level":"WARN"},"message":"x","ecs":{"version":"8.11"}}"#
        );
    }
}
