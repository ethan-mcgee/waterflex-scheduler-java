//! The scheduler, as a server.

use service::api::router;
use service::log;
use service::scheduler::Scheduler;
use service::settings::Settings;
use std::env;
use std::net::Ipv4Addr;
use std::process::ExitCode;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::time::timeout;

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

/// Answers calls until the process is told to stop, and those in progress for as long as the grace lasts.
async fn serve(settings: Settings) -> Result<(), String> {
    let (port, grace) = (settings.port, settings.grace);
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await;
    let listener = listener.map_err(|error| format!("Port {port} cannot be used: {error}"))?;
    log::info(format_args!("Scheduler release {} at commit {}", settings.release, settings.revision));
    let (searches, threads) = (settings.searches, settings.threads);
    log::info(format_args!("Port {port}; calculations at once: {searches}, threads for each: {threads}"));
    let (stop, mut stopping) = watch::channel(false);
    let server = axum::serve(listener, router(Arc::new(Scheduler::new(settings))))
        .with_graceful_shutdown(async move { drop(stopping.wait_for(|stop| *stop).await) });
    let server = tokio::spawn(async move { server.await });
    told_to_stop().await;
    log::info("Stopping");
    let _ = stop.send(true);
    if timeout(grace, server).await.is_err() {
        log::warn(format_args!("Calls were still in progress after {} s", grace.as_secs()));
    }
    Ok(())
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
