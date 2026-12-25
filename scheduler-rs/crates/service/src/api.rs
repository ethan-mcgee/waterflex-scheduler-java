//! The HTTP side of the scheduler: the operations of `docs/api/openapi-v1.yaml` under `/api/v1`, and `/health`. The
//! metrics are apart from them, on a port that hosts do not reach.

use crate::answer::{ErrorCode, Problem, Reply};
use crate::context::{self, Context};
use crate::json::MAX_BYTES;
use crate::log;
use crate::refused::{failed, unstored};
use crate::request::Operation;
use crate::scheduler::Scheduler;
use crate::store::Failure;
use axum::body::{Body, Bytes, HttpBody, to_bytes};
use axum::extract::rejection::PathRejection;
use axum::extract::{Extension, FromRequest, MatchedPath, OriginalUri, Path, Request, State};
use axum::http::header::{ALLOW, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, LOCATION, RETRY_AFTER, WWW_AUTHENTICATE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{Next, from_fn, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{Router, get, post};
use futures_util::FutureExt;
use http_body::{Frame, SizeHint};
use http_body_util::{BodyExt, LengthLimitError, Limited};
use std::error::Error;
use std::ops::DerefMut;
use std::panic::AssertUnwindSafe;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context as Waiting, Poll};
use std::time::{Duration, Instant};
use tokio::time::timeout;
use tower_layer::Layer;

/// The version of the contract, which every answer under `/api/v1` names.
pub const VERSION: &str = "1.17.0";

/// How much is read of what a call has left of its body: all that the proxy lets through, which is more than a call takes.
const UNREAD_BYTES: usize = 2 * MAX_BYTES;

/// How long it is read.
const UNREAD_TIME: Duration = Duration::from_secs(10);

/// The client that a call's token belongs to.
#[derive(Clone)]
struct Tenant(String);

/// Everything that hosts can call.
pub fn router(scheduler: Arc<Scheduler>) -> Router {
    let operations = Router::new()
        .route("/whoami", get(whoami))
        .route("/daily/proposals", post(daily))
        .route("/daily/proposals/{proposalId}/commit", post(commit))
        .route("/repairs/proposals", post(repair))
        .route("/booking/offers", post(offer))
        .route("/booking/offers/{offerId}/select", post(select))
        .route("/booking/offers/{offerId}/release", post(release))
        .route("/booking/holds/{holdId}/confirm", post(confirm))
        .route("/routes/evaluate", post(evaluate))
        .route("/routes/geometry", post(draw))
        .route("/routes/insertions", post(insert))
        .route("/requests/{requestId}", get(describe).delete(cancel))
        .route_layer(from_fn(name))
        .fallback(unknown)
        .with_state(scheduler.clone());
    // Around the operations rather than on them, so that a call without a token learns nothing about what there is.
    let operations = from_fn_with_state(scheduler.clone(), admit).layer(operations);
    let operations = from_fn_with_state(scheduler.clone(), observe).layer(operations);
    Router::new()
        .route("/health", get(health))
        .route("/health/live", get(async || json(StatusCode::OK, r#"{"status":"ok"}"#.into())))
        .with_state(scheduler)
        .nest_service("/api/v1", operations)
        .layer(from_fn(hear_out))
}

/// What the operator's monitoring calls.
pub fn management(scheduler: Arc<Scheduler>) -> Router {
    let metrics = async |State(scheduler): State<Arc<Scheduler>>| {
        ([(CONTENT_TYPE, "text/plain;version=0.0.4;charset=utf-8")], scheduler.metrics())
    };
    let status = async |State(scheduler): State<Arc<Scheduler>>| {
        if scheduler.health().await.sound() {
            json(StatusCode::OK, r#"{"status":"UP"}"#.into())
        } else {
            json(StatusCode::SERVICE_UNAVAILABLE, r#"{"status":"DOWN"}"#.into())
        }
    };
    let router = Router::new().route("/actuator/prometheus", get(metrics)).route("/actuator/health", get(status));
    router.with_state(scheduler)
}

/// Tells a host whose token it uses.
async fn whoami(Extension(Tenant(tenant)): Extension<Tenant>) -> Reply {
    Reply::new(200, &serde_json::json!({ "tenantId": tenant }))
}

async fn daily(state: State<Arc<Scheduler>>, tenant: Extension<Tenant>, headers: HeaderMap, body: Text) -> Reply {
    propose(state, tenant, Operation::DailyProposal, &headers, body).await
}

async fn repair(state: State<Arc<Scheduler>>, tenant: Extension<Tenant>, headers: HeaderMap, body: Text) -> Reply {
    propose(state, tenant, Operation::RepairProposal, &headers, body).await
}

async fn propose(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    operation: Operation,
    headers: &HeaderMap,
    Text(body): Text,
) -> Reply {
    if respond_async(headers) {
        scheduler.enqueue(&tenant, operation, &body).await
    } else {
        scheduler.propose(&tenant, operation, &body).await
    }
}

async fn commit(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    id: Result<Path<String>, PathRejection>,
    Text(body): Text,
) -> Reply {
    scheduler.commit(&tenant, &named(id), &body).await
}

async fn offer(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    Text(body): Text,
) -> Reply {
    scheduler.offer(&tenant, &body).await
}

async fn select(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    id: Result<Path<String>, PathRejection>,
    Text(body): Text,
) -> Reply {
    scheduler.select(&tenant, &named(id), &body).await
}

async fn release(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    id: Result<Path<String>, PathRejection>,
    Text(body): Text,
) -> Reply {
    scheduler.give_back(&tenant, &named(id), &body).await
}

async fn confirm(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    id: Result<Path<String>, PathRejection>,
    Text(body): Text,
) -> Reply {
    scheduler.confirm(&tenant, &named(id), &body).await
}

async fn evaluate(State(scheduler): State<Arc<Scheduler>>, Text(body): Text) -> Reply {
    scheduler.evaluate(&body).await
}

async fn draw(State(scheduler): State<Arc<Scheduler>>, Text(body): Text) -> Reply {
    scheduler.draw(&body).await
}

async fn insert(State(scheduler): State<Arc<Scheduler>>, Text(body): Text) -> Reply {
    scheduler.insert(&body).await
}

async fn describe(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    id: Result<Path<String>, PathRejection>,
) -> Reply {
    scheduler.describe(&tenant, &named(id)).await
}

async fn cancel(
    State(scheduler): State<Arc<Scheduler>>,
    Extension(Tenant(tenant)): Extension<Tenant>,
    id: Result<Path<String>, PathRejection>,
) -> Result<StatusCode, Reply> {
    scheduler.cancel(&tenant, &named(id)).await.map(|()| StatusCode::ACCEPTED)
}

/// The ID in a path. One that is no text is no ID either, and neither is an empty one.
fn named(id: Result<Path<String>, PathRejection>) -> String {
    id.map(|Path(id)| id).unwrap_or_default()
}

/// Whether a call prefers not to wait for the answer (RFC 7240).
fn respond_async(headers: &HeaderMap) -> bool {
    let preferences = headers.get_all("prefer").into_iter().filter_map(|value| value.to_str().ok());
    let mut names = preferences.flat_map(|value| value.split(',')).filter_map(|one| one.split([';', '=']).next());
    names.any(|name| name.trim().eq_ignore_ascii_case("respond-async"))
}

async fn unknown(method: Method, OriginalUri(uri): OriginalUri) -> Reply {
    Problem::new(ErrorCode::NotFound, format!("No operation at {method} {}", uri.path())).into()
}

async fn health(State(scheduler): State<Arc<Scheduler>>) -> Response {
    let health = scheduler.health().await;
    let status = if health.sound() { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE };
    json(status, serde_json::to_string(&health).expect("always JSON"))
}

/// Reads what a call has left of its body before it is answered. Whoever sends a large body looks at the answer when all
/// of it is sent, and a connection that is closed with something unread is reset: the proxy would take the replica for a
/// broken one, and the host would get a 503 in place of a 401 or a 413.
async fn hear_out(request: Request, next: Next) -> Response {
    let (head, body) = request.into_parts();
    let body = Lent(Arc::new(Mutex::new(body)));
    let answer = next.run(Request::from_parts(head, Body::new(body.clone()))).await;
    discard(body).await;
    answer
}

/// Reads a body to its end, as far as that is within reason.
async fn discard(body: impl HttpBody<Error = axum::Error> + Unpin) {
    let mut body = Limited::new(body, UNREAD_BYTES);
    let _ = timeout(UNREAD_TIME, async { while let Some(Ok(_)) = body.frame().await {} }).await;
}

/// A body that somebody else reads on when its reader has had enough.
#[derive(Clone)]
struct Lent(Arc<Mutex<Body>>);

impl Lent {
    fn body(&self) -> impl DerefMut<Target = Body> {
        self.0.lock().expect("no panic with the lock")
    }
}

impl HttpBody for Lent {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(self: Pin<&mut Self>, waiting: &mut Waiting<'_>) -> Poll<Option<Result<Frame<Bytes>, axum::Error>>> {
        Pin::new(&mut *self.body()).poll_frame(waiting)
    }

    fn is_end_stream(&self) -> bool {
        self.body().is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body().size_hint()
    }
}

/// Works on a call to its end, and tells the log and the metrics of it.
async fn observe(
    State(scheduler): State<Arc<Scheduler>>,
    OriginalUri(uri): OriginalUri,
    request: Request,
    next: Next,
) -> Response {
    let (started, method, context) = (Instant::now(), request.method().clone(), Arc::new(Context::default()));
    let work = context::within(context.clone(), async move {
        let answer = AssertUnwindSafe(next.run(request)).catch_unwind().await;
        let mut answer = answer.unwrap_or_else(|_| Reply::from(failed("a panic")).into_response());
        answer.headers_mut().insert("x-scheduler-version", HeaderValue::from_static(VERSION));
        let (route, status, time) = (context.route(), answer.status(), started.elapsed());
        let operation = format!("{method} {}", route.map_or_else(|| uri.path().replace('"', "%22"), Into::into));
        let breakdown = if context.worked() { context.breakdown() } else { String::new() };
        let (code, elapsed) = (status.as_u16(), time.as_millis());
        log::info(format_args!(r#"api operation="{operation}" status={code} elapsedMs={elapsed}{breakdown}"#));
        scheduler.metrics.answered(&method, route, status, time);
        if context.worked() {
            scheduler.metrics.worked(&operation, &context);
        }
        answer
    });
    // On its own, so that it goes on when the host hangs up and has the answer when the host asks again.
    tokio::spawn(work).await.unwrap_or_else(|panicked| Reply::from(failed(panicked)).into_response())
}

/// Notes which operation a call is for, which only the router knows.
async fn name(path: MatchedPath, request: Request, next: Next) -> Response {
    context::route(path.as_str());
    next.run(request).await
}

/// Lets a call with a client's token through.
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
            context::tenant(&tenant);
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
struct Text(String);

impl<S: Sync> FromRequest<S> for Text {
    type Rejection = Reply;

    async fn from_request(request: Request, _: &S) -> Result<Self, Reply> {
        text(request.into_body()).await.map(Self)
    }
}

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
        let headers = response.headers_mut();
        headers.extend(self.retry_after.map(|seconds| (RETRY_AFTER, HeaderValue::from(seconds))));
        if let Some(location) = self.location.and_then(|location| HeaderValue::from_str(&location).ok()) {
            headers.insert(LOCATION, location);
            headers.insert("preference-applied", HeaderValue::from_static("respond-async"));
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::answer::{ErrorCode, SkipReason};
    use futures_util::{StreamExt, stream};
    use std::convert::Infallible;
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::time::Instant;

    fn contract() -> String {
        let contract = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../docs/api/openapi-v1.yaml");
        fs::read_to_string(contract).expect("the contract")
    }

    #[test]
    fn names_the_version_of_the_contract() {
        let contract = contract();
        let version = contract.lines().find_map(|line| line.strip_prefix("  version: ")).expect("a version");
        assert_eq!(version.trim_matches(['\'', '"']), VERSION);
    }

    #[test]
    fn knows_every_code_and_reason_of_the_contract() {
        let contract = contract();
        let listed = |schema: &str| {
            let (_, schema) = contract.split_once(&format!("\n    {schema}:\n")).expect("a schema");
            let (_, names) = schema.split_once("enum: [").expect("a list of names");
            let (names, _) = names.split_once(']').expect("its end");
            names.split(',').map(str::trim).collect::<Vec<_>>()
        };
        let (codes, reasons) = (listed("Problem"), listed("SkippedTechnicianDay"));
        assert!(codes.len() > 10 && codes.iter().all(|name| ErrorCode::named(name).is_some()), "{codes:?}");
        assert!(reasons.len() > 1 && reasons.iter().all(|name| SkipReason::named(name).is_some()), "{reasons:?}");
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

    #[tokio::test(start_paused = true)]
    async fn does_not_read_forever_what_nobody_wants() {
        let part = Bytes::from(vec![b'x'; MAX_BYTES / 8]);
        let read = Arc::new(AtomicUsize::new(0));
        let count = read.clone();
        let parts = stream::repeat_with(move || {
            count.fetch_add(1, Ordering::Relaxed);
            Ok::<_, Infallible>(part.clone())
        });
        let started = Instant::now();
        discard(Body::from_stream(parts.clone().take(12))).await;
        assert_eq!(read.swap(0, Ordering::Relaxed), 12, "to its end");
        discard(Body::from_stream(parts)).await;
        assert_eq!(read.load(Ordering::Relaxed), 17, "to the first part beyond the limit");
        assert_eq!(started.elapsed(), Duration::ZERO);
        discard(Body::from_stream(stream::pending::<Result<Bytes, Infallible>>())).await;
        assert_eq!(started.elapsed(), UNREAD_TIME);
    }

    #[test]
    fn queues_only_what_prefers_it() {
        let prefers = |values: &[&'static str]| {
            let values =
                values.iter().map(|value| ("prefer".parse().expect("a name"), HeaderValue::from_static(value)));
            let mut headers = HeaderMap::new();
            for (name, value) in values {
                let name: axum::http::HeaderName = name;
                headers.append(name, value);
            }
            respond_async(&headers)
        };
        for values in [
            &["respond-async"][..],
            &["Respond-Async"],
            &["wait=10, respond-async"],
            &["respond-async; wait=10"],
            &[" respond-async = x"],
            &["return=minimal", "handling=lenient,respond-async"],
        ] {
            assert!(prefers(values), "{values:?}");
        }
        for values in [
            &[][..],
            &[""],
            &["wait=10"],
            &["x=respond-async"],
            &["respond-asynchronously"],
            &["return; respond-async"],
        ] {
            assert!(!prefers(values), "{values:?}");
        }
    }

    #[test]
    fn takes_only_what_looks_like_a_token() {
        let letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM-_01";
        let read = |value: String| {
            let headers = HeaderMap::from_iter([(AUTHORIZATION, HeaderValue::from_str(&value).expect("a header"))]);
            token(&headers).map(ToOwned::to_owned)
        };
        assert_eq!(read(format!("Bearer wfs_{letters}")), Some(format!("wfs_{letters}")));
        for value in [
            format!("bearer wfs_{letters}"),
            format!("Bearer  wfs_{letters}"),
            format!("Bearer wfs_{letters} "),
            format!("Bearer wfs_{letters}0"),
            format!("Bearer wfs_{}", &letters[1..]),
            format!("Bearer wfs_{}+", &letters[1..]),
            format!("Bearer {letters}"),
            "Basic dXNlcjpwYXNz".into(),
        ] {
            assert_eq!(read(value.clone()), None, "{value}");
        }
        assert_eq!(token(&HeaderMap::new()), None);
    }
}
