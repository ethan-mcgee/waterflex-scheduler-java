//! The scheduler as the program that a deployment starts and stops.

use crate::host::{Roads, endless, large, until};
use crate::replica::{Replica, id};
use axum::http::Method;
use serde_json::Value;
use std::net::Ipv4Addr;
use std::process::Stdio;
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;
use tokio::time::timeout;

const PROGRAM: &str = env!("CARGO_BIN_EXE_scheduler");

#[tokio::test]
async fn does_not_start_with_wrong_settings() {
    let wrong = Command::new(PROGRAM).env("SERVER_PORT", "all").output().await.expect("the program");
    assert_eq!(wrong.status.code(), Some(1));
    let said = String::from_utf8(wrong.stdout).expect("a text");
    let what = "SCHEDULER_RETENTION_DAYS is required: how many days the store keeps requests and answers";
    assert!(said.ends_with(&format!(" ERROR [tenant= request=] {what}\n")), "{said}");
}

/// Starts the program and gives it a request for its queue and a call. Once it works on both, it is told to stop. Gives
/// the status that the call has and what the program said.
async fn stopped(replica: &mut Replica, queued: &Value, called: &Value) -> (u16, Vec<Value>) {
    let mut free = Vec::new();
    for _ in 0..2 {
        free.push(TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.expect("a free port"));
    }
    let [port, management] = [0, 1].map(|at: usize| free[at].local_addr().expect("a bound port").port());
    drop(free);
    let mut program = Command::new(PROGRAM);
    program
        .envs(&replica.variables)
        .env("SERVER_PORT", port.to_string())
        .env("MANAGEMENT_PORT", management.to_string());
    let running = program.kill_on_drop(true).stdout(Stdio::piped()).spawn().expect("the program");
    let process = running.id().expect("a running program").to_string();
    until(async || TcpStream::connect((Ipv4Addr::LOCALHOST, management)).await.is_ok()).await;
    let monitor = replica.client(&format!("http://127.0.0.1:{management}")).await;
    replica.host.base = format!("http://127.0.0.1:{port}");
    assert_eq!(replica.host.call(Method::GET, "/health/live", None, "").await.status, 200);
    assert_eq!(replica.host.call(Method::GET, r#"/api/v1/"x"#, None, "").await.status, 401);
    assert_eq!(replica.queue(queued).await.status, 202);
    let call = replica.call(called).await;
    until(async || {
        let page = monitor.call(Method::GET, "/actuator/prometheus", None, "").await.body;
        page.lines().any(|line| line == "scheduler_admission_active 2")
    })
    .await;
    assert!(Command::new("kill").args(["-TERM", &process]).status().await.expect("a signal").success());
    let ended = timeout(Duration::from_secs(30), running.wait_with_output()).await.expect("an end").expect("a status");
    assert!(ended.status.success(), "{ended:?}");
    let said = String::from_utf8(ended.stdout).expect("a text");
    let lines = said.lines().map(|line| serde_json::from_str(line).unwrap_or_else(|_| panic!("{line}"))).collect();
    (call.await.expect("no panic").status, lines)
}

/// The line about a request that begins like this.
fn line<'a>(lines: &'a [Value], request: &Value, begins: &str) -> &'a str {
    let own = lines.iter().filter(|line| line["requestId"] == id(request));
    let mut texts = own.map(|line| line["message"].as_str().expect("a text"));
    texts.find(|text| text.starts_with(begins)).unwrap_or_else(|| panic!("no {begins} in {lines:?}"))
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "needs a database"]
async fn ends_when_told_to_but_first_what_it_has_begun() {
    let settings = [
        ("SCHEDULER_DAILY_QUEUE_DRAIN_MS", "0"),
        ("SCHEDULER_SEARCH_BACKGROUND_LIMIT", "2"),
        ("LOGGING_STRUCTURED_FORMAT_CONSOLE", "ecs"),
    ];
    let mut replica = Replica::new("program", &Roads::new("map"), &settings).await;
    let (queued, called) = (endless("omaha"), large("omaha"));
    let (status, lines) = stopped(&mut replica, &queued, &called).await;
    assert_eq!(status, 201);
    let (state, attempts, _) = replica.job(&queued).await;
    assert_eq!((state.as_str(), attempts), ("QUEUED", 0));
    let text = line(&lines, &called, r#"api operation="POST /api/v1/daily/proposals" status=201 elapsedMs="#);
    let names: Vec<&str> = text.split(' ').skip(5).filter_map(|field| Some(field.split_once('=')?.0)).collect();
    let phases = ["queueMs", "routingMs", "calculationMs", "dbMs", "dbCalls", "routingPairs", "cacheHits", "fetched"];
    assert_eq!(names, phases, "{text}");
    line(&lines, &queued, r#"api operation="POST /api/v1/daily/proposals" status=202 elapsedMs="#);
    line(&lines, &queued, r#"job operation="QUEUED DAILY_PROPOSAL" status=again after=0s attempt=1 elapsedMs="#);
    let tenant = &lines.iter().find(|line| line["requestId"] == id(&called)).expect("a line")["tenant"];
    assert_eq!(tenant, replica.host.tenant.as_str());
    // Anybody can send a path with a quotation mark, which must not end the field.
    let nobody = r#"api operation="GET /api/v1/%22x" status=401 elapsedMs="#;
    let begins = |line: &Value| line["message"].as_str().is_some_and(|text| text.starts_with(nobody));
    assert!(lines.iter().any(begins), "{lines:?}");

    // A call that takes too long has to be sent again.
    replica.variables.insert("SCHEDULER_SHUTDOWN_GRACE".into(), "0s".into());
    replica.clear().await;
    let (queued, called) = (endless("omaha"), endless("omaha"));
    let (status, lines) = stopped(&mut replica, &queued, &called).await;
    assert_eq!((status, replica.host.stored(&called).await), (503, None));
    assert_eq!(replica.job(&queued).await.0, "QUEUED");
    let text = line(&lines, &called, r#"api operation="POST /api/v1/daily/proposals" status=503 elapsedMs="#);
    let stored = text.ends_with(" fetched=0") && !text.contains(" cacheHits=0 ");
    assert!(stored, "the first of these days has left its roads in the store: {text}");
}
