//! The scheduler, as a server.

use service::api::{management, router};
use service::log;
use service::scheduler::{Scheduler, Stage};
use service::settings::Settings;
use std::env;
use std::net::Ipv4Addr;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::time::timeout;

/// How long work that is given up may take to put its request back.
const UNWIND: Duration = Duration::from_secs(5);

#[tokio::main]
async fn main() -> ExitCode {
    let served = match Settings::read(|name| env::var(name).ok()) {
        Ok(settings) => serve(settings).await,
        Err(what) => Err(what),
    };
    served.map_or_else(
        |what| {
            log::error(what);
            ExitCode::FAILURE
        },
        |()| ExitCode::SUCCESS,
    )
}

/// Answers calls and works off the queue until the process is told to stop. Then what is in progress has some time to end,
/// first the queue and then the calls, and the rest is given back.
async fn serve(settings: Settings) -> Result<(), String> {
    if settings.structured {
        log::structured();
    }
    let (drain, grace) = (settings.drain, settings.grace);
    let (port, management_port) = (settings.port, settings.management_port);
    let (calls, monitoring) = (listen(port).await?, listen(management_port).await?);
    log::info(format_args!("Scheduler release {} at commit {}", settings.release, settings.revision));
    let (role, bookings) = (settings.role.name(), settings.bookings);
    let (searches, threads) = (settings.searches, settings.threads);
    log::info(format_args!("Role {role}, port {port}, metrics on port {management_port}"));
    log::info(format_args!(
        "Bookings at once: {bookings}, calculations at once: {searches}, threads for each: {threads}"
    ));
    let scheduler = Arc::new(Scheduler::new(settings));
    let closing = scheduler.clone();
    let calls = axum::serve(calls, router(scheduler.clone()))
        .with_graceful_shutdown(async move { closing.reached(Stage::Closing).await });
    let mut calls = tokio::spawn(async move { calls.await });
    tokio::spawn(axum::serve(monitoring, management(scheduler.clone())).into_future());
    tokio::spawn(scheduler.clone().keep_clean());
    let mut queue = tokio::spawn(scheduler.clone().work());

    told_to_stop().await;
    log::info("Stopping");
    scheduler.enter(Stage::Draining);
    if timeout(drain, &mut queue).await.is_err() {
        log::info(format_args!("Queued requests were still in progress after {} s", drain.as_secs()));
        scheduler.enter(Stage::Drained);
        drop(timeout(UNWIND, queue).await);
    }
    scheduler.enter(Stage::Closing);
    if timeout(grace, &mut calls).await.is_err() {
        log::warn(format_args!("Calls were still in progress after {} s", grace.as_secs()));
        scheduler.enter(Stage::Closed);
        drop(timeout(UNWIND, calls).await);
    }
    Ok(())
}

async fn listen(port: u16) -> Result<TcpListener, String> {
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await;
    listener.map_err(|error| format!("Port {port} cannot be used: {error}"))
}

/// Waits until somebody stops the process.
async fn told_to_stop() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut told) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = told.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
