//! Calls to the services beside this one, the routing service and Nominatim: HTTP without TLS on the private network.

use axum::body::Bytes;
use axum::http::uri::Scheme;
use axum::http::{Request, StatusCode, Uri};
use http_body_util::{BodyExt, Full, Limited};
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::{TokioExecutor, TokioTimer};
use serde::de::DeserializeOwned;
use std::fmt;
use std::time::Duration;

/// How long a service may take to accept a connection.
const CONNECT: Duration = Duration::from_secs(2);
/// How long a connection is kept for the next call. The services themselves close an idle one after 20 seconds.
const IDLE: Duration = Duration::from_secs(10);
/// The most bytes of an answer.
const MOST_BYTES: usize = 8 * 1024 * 1024;

/// The address of a service, `http://host:port`, perhaps with a path that all its operations lie under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base(String);

impl Base {
    /// Reads the address, or `None` when it is no absolute `http` URL or has a query.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let uri: Uri = text.parse().ok()?;
        let sound = uri.scheme() == Some(&Scheme::HTTP) && uri.host().is_some_and(|host| !host.is_empty());
        (sound && uri.query().is_none() && !text.contains('#')).then(|| Self(text.trim_end_matches('/').into()))
    }
}

impl fmt::Display for Base {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

/// Why a call has no answer to read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unanswered {
    /// It took longer than it may.
    Late,
    /// The service could not be reached, or stopped in the middle of its answer.
    Unreachable,
    /// The service answered with this status.
    Refused(StatusCode),
    /// The answer is not what the service says it sends.
    Malformed,
}

impl fmt::Display for Unanswered {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Late => formatter.write_str("no answer in time"),
            Self::Unreachable => formatter.write_str("unreachable"),
            Self::Refused(status) => write!(formatter, "HTTP {}", status.as_u16()),
            Self::Malformed => formatter.write_str("malformed answer"),
        }
    }
}

/// Calls services and keeps the connections to them.
#[derive(Debug, Clone)]
pub struct Caller(Client<HttpConnector, Full<Bytes>>);

impl Default for Caller {
    fn default() -> Self {
        let mut connector = HttpConnector::new();
        connector.set_connect_timeout(Some(CONNECT));
        connector.set_nodelay(true);
        let mut client = Client::builder(TokioExecutor::new());
        Self(client.pool_timer(TokioTimer::new()).pool_idle_timeout(IDLE).build(connector))
    }
}

impl Caller {
    /// Sends a request and reads the body of its answer, whose status has to be 200, all within this time.
    ///
    /// # Errors
    /// When there is no such answer.
    pub async fn send(&self, request: Request<Full<Bytes>>, patience: Duration) -> Result<Bytes, Unanswered> {
        let answer = async {
            let answer = self.0.request(request).await.map_err(|_| Unanswered::Unreachable)?;
            if answer.status() != StatusCode::OK {
                return Err(Unanswered::Refused(answer.status()));
            }
            let body = Limited::new(answer.into_body(), MOST_BYTES).collect().await;
            Ok(body.map_err(|_| Unanswered::Unreachable)?.to_bytes())
        };
        tokio::time::timeout(patience, answer).await.unwrap_or(Err(Unanswered::Late))
    }

    /// The same with an answer in JSON. Fields that are not asked for are ignored.
    ///
    /// # Errors
    /// When there is no such answer, or it cannot be read as a `T`.
    pub async fn read<T: DeserializeOwned>(
        &self,
        request: Request<Full<Bytes>>,
        patience: Duration,
    ) -> Result<T, Unanswered> {
        serde_json::from_slice(&self.send(request, patience).await?).map_err(|_| Unanswered::Malformed)
    }
}

/// A `GET` of this URL.
///
/// # Panics
/// When the text is no URL. A [`Base`] with a path behind it always is one.
#[must_use]
pub fn get(url: &str) -> Request<Full<Bytes>> {
    Request::get(url).body(Full::default()).expect("a URL")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_address_of_a_service() {
        for (text, base) in [
            ("http://routing-service:8001", "http://routing-service:8001"),
            ("http://10.0.0.7:8001/", "http://10.0.0.7:8001"),
            ("http://maps/omaha", "http://maps/omaha"),
        ] {
            assert_eq!(Base::parse(text).map(|base| base.to_string()).as_deref(), Some(base));
        }
        for text in
            ["", "routing-service:8001", "/health", "https://maps", "ftp://maps", "http://", "http://a?b", "http://a#b"]
        {
            assert_eq!(Base::parse(text), None, "{text}");
        }
    }
}
