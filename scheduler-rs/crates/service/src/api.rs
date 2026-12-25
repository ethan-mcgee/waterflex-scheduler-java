//! The HTTP side of the scheduler: the operations of `docs/api/openapi-v1.yaml` under `/api/v1`, and `/health`.

use crate::answer::{ErrorCode, Problem, Reply};
use crate::json::MAX_BYTES;
use crate::proposals::{failed, unstored};
use crate::request::Operation;
use crate::scheduler::Scheduler;
use crate::store::Failure;
use axum::body::{Body, HttpBody, to_bytes};
use axum::extract::{Extension, OriginalUri, Request, State};
use axum::http::header::{ALLOW, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, RETRY_AFTER, WWW_AUTHENTICATE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{Router, get, post};
use http_body_util::LengthLimitError;
use std::error::Error;
use std::sync::Arc;
use tower_layer::Layer;

/// The version of the contract, which every answer under `/api/v1` names.
pub const VERSION: &str = "1.15.0";

/// The client that a call's token belongs to.
#[derive(Clone)]
struct Tenant(String);

/// Everything that can be called.
pub fn router(scheduler: Arc<Scheduler>) -> Router {
    let operations = Router::new()
        .route("/daily/proposals", post(daily))
        .route("/repairs/proposals", post(repair))
        .fallback(unknown)
        .with_state(scheduler.clone());
    // Around the operations rather than on them, so that a call without a token learns nothing about what there is.
    let operations = from_fn_with_state(scheduler.clone(), admit).layer(operations);
    Router::new()
        .route("/health", get(health))
        .route("/health/live", get(async || json(StatusCode::OK, r#"{"status":"ok"}"#.into())))
        .with_state(scheduler)
        .nest_service("/api/v1", operations)
}

async fn daily(state: State<Arc<Scheduler>>, tenant: Extension<Tenant>, body: Body) -> Reply {
    propose(state, tenant, Operation::DailyProposal, body).await
}

async fn repair(state: State<Arc<Scheduler>>, tenant: Extension<Tenant>, body: Body) -> Reply {
    propose(state, tenant, Operation::RepairProposal, body).await
}

async fn propose(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    operation: Operation,
    body: Body,
) -> Reply {
    match text(body).await {
        Err(refused) => refused,
        // On its own, so that it goes on when the host hangs up and has the answer when the host asks again.
        Ok(body) => tokio::spawn(scheduler.propose(tenant, operation, body))
            .await
            .unwrap_or_else(|panicked| failed(panicked).into()),
    }
}

async fn unknown(method: Method, OriginalUri(uri): OriginalUri) -> Reply {
    Problem::new(ErrorCode::NotFound, format!("No operation at {method} {}", uri.path())).into()
}

async fn health(State(scheduler): State<Arc<Scheduler>>) -> Response {
    let health = scheduler.health().await;
    let status = if health.sound() { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE };
    json(status, serde_json::to_string(&health).expect("always JSON"))
}

/// Lets a call with a client's token through, and puts what every answer has on the answer.
async fn admit(
    State(scheduler): State<Arc<Scheduler>>,
    OriginalUri(uri): OriginalUri,
    mut request: Request,
    next: Next,
) -> Response {
    let method = request.method().clone();
    let tenant = match token(request.headers()) {
        Some(token) => scheduler.store.tenant(token).await,
        None => Ok(None),
    };
    let mut response = match tenant {
        Ok(Some(tenant)) => {
            request.extensions_mut().insert(Tenant(tenant));
            next.run(request).await
        }
        Ok(None) => (StatusCode::UNAUTHORIZED, [(WWW_AUTHENTICATE, "Bearer"), (CONTENT_LENGTH, "0")]).into_response(),
        Err(failure) => {
            let mut problem = unstored(&failure);
            if let Failure::Lost(_) = failure {
                problem.message = "The scheduler could not check the token; retry after the Retry-After seconds".into();
            }
            Reply::from(problem).into_response()
        }
    };
    if response.status() == StatusCode::METHOD_NOT_ALLOWED {
        response = misused(&method, uri.path(), response.headers());
    }
    response.headers_mut().insert("x-scheduler-version", HeaderValue::from_static(VERSION));
    response
}

/// The bearer token of a call, when it looks like one of the scheduler's: `wfs_` and 32 bytes in base64url.
fn token(headers: &HeaderMap) -> Option<&str> {
    let token = headers.get(AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")?;
    let secret = token.strip_prefix("wfs_")?.as_bytes();
    let known = |byte: &u8| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_');
    (secret.len() == 43 && secret.iter().all(known)).then_some(token)
}

/// The answer to a call with a method that its path does not have. The router tells which ones it has.
fn misused(method: &Method, path: &str, headers: &HeaderMap) -> Response {
    let allowed = headers.get(ALLOW).and_then(|allowed| allowed.to_str().ok()).unwrap_or_default();
    let mut allowed: Vec<&str> = allowed.split(',').filter(|method| *method != "HEAD").collect();
    allowed.sort_unstable();
    let what = format!("{method} is not allowed on {path}; use {}", allowed.join(" or "));
    let mut response = Reply { status: 405, ..Problem::new(ErrorCode::InvalidRequest, what).into() }.into_response();
    response.headers_mut().extend(HeaderValue::from_str(&allowed.join(", ")).ok().map(|allowed| (ALLOW, allowed)));
    response
}

/// The body of a call, unless it is too large.
async fn text(body: Body) -> Result<String, Reply> {
    let refused = |status, what: String| Reply { status, ..Problem::new(ErrorCode::InvalidRequest, what).into() };
    let large = || refused(413, format!("The request body exceeds {MAX_BYTES} bytes"));
    if body.size_hint().lower() > MAX_BYTES as u64 {
        return Err(large());
    }
    let bytes = to_bytes(body, MAX_BYTES).await.map_err(|error| {
        let long = error.source().is_some_and(|source| source.is::<LengthLimitError>());
        // Any other error means that the host is gone, so nobody reads this.
        if long { large() } else { refused(400, "The request body ended early".into()) }
    })?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn json(status: StatusCode, body: String) -> Response {
    (status, [(CONTENT_TYPE, "application/json")], body).into_response()
}

impl IntoResponse for Reply {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let mut response = json(status, self.body);
        response.headers_mut().extend(self.retry_after.map(|seconds| (RETRY_AFTER, HeaderValue::from(seconds))));
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    #[test]
    fn names_the_version_of_the_contract() {
        let contract = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../docs/api/openapi-v1.yaml");
        let contract = fs::read_to_string(contract).expect("the contract");
        let version = contract.lines().find_map(|line| line.strip_prefix("  version: ")).expect("a version");
        assert_eq!(version.trim_matches(['\'', '"']), VERSION);
    }

    #[tokio::test]
    async fn reads_a_body_of_unknown_length_up_to_the_limit() {
        let parts = |count| {
            let part = || Ok::<_, std::io::Error>(vec![b'x'; MAX_BYTES / 4]);
            text(Body::from_stream(futures_util::stream::iter((0..count).map(move |_| part()))))
        };
        assert_eq!(parts(4).await.map(|text| text.len()), Ok(MAX_BYTES));
        assert_eq!(parts(5).await.map_err(|refused| refused.status), Err(413));
        assert_eq!(text(Body::from(&b"\xFFx"[..])).await.as_deref(), Ok("\u{FFFD}x"));
    }

    #[test]
    fn takes_only_what_looks_like_a_token() {
        let secret = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM-_01";
        let read = |value: String| {
            let headers = HeaderMap::from_iter([(AUTHORIZATION, HeaderValue::from_str(&value).expect("a header"))]);
            token(&headers).map(ToOwned::to_owned)
        };
        assert_eq!(read(format!("Bearer wfs_{secret}")), Some(format!("wfs_{secret}")));
        for value in [
            format!("bearer wfs_{secret}"),
            format!("Bearer  wfs_{secret}"),
            format!("Bearer wfs_{secret} "),
            format!("Bearer wfs_{secret}0"),
            format!("Bearer wfs_{}", &secret[1..]),
            format!("Bearer wfs_{}+", &secret[1..]),
            format!("Bearer {secret}"),
            "Basic dXNlcjpwYXNz".into(),
        ] {
            assert_eq!(read(value.clone()), None, "{value}");
        }
        assert_eq!(token(&HeaderMap::new()), None);
    }
}
