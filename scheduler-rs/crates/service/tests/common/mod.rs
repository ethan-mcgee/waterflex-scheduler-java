//! What the tests with a network have in common.

use axum::Router;
use service::http::Base;
use std::net::Ipv4Addr;
use tokio::net::TcpListener;

/// Serves this on a free port for as long as the test runs, and tells where.
pub async fn serve(router: Router) -> Base {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.expect("a free port");
    let address = listener.local_addr().expect("a bound port");
    tokio::spawn(async move { axum::serve(listener, router).await });
    Base::parse(&format!("http://{address}")).expect("a URL")
}
