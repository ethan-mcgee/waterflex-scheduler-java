//! Why a request gets something other than what it asks for, and what its host is told.

use crate::answer::{Answer, Document, ErrorCode, Problem, Reply};
use crate::calculate::Failed;
use crate::json::Invalid;
use crate::log;
use crate::store::{self, Declined};
use std::fmt::Display;
use std::time::Duration;

/// Why a request has no answer to keep.
#[derive(Debug)]
pub(crate) enum Refused {
    /// The host is told this. When it [settles](ErrorCode::settles) the matter, it is the answer after all.
    Problem(Problem),
    /// There is no slot, and probably none for this long.
    Busy(Duration),
    /// The store failed.
    Unstored(store::Failure),
    /// The scheduler stops.
    Stopped,
}

impl Refused {
    /// The roads or the places cannot be had now.
    pub(crate) fn unrouted(what: &str) -> Self {
        Problem::new(ErrorCode::RoutingUnavailable, what).into()
    }

    /// The work took longer than it may.
    pub(crate) fn late() -> Self {
        Problem::new(ErrorCode::CalculationUnavailable, "The calculation deadline passed").into()
    }

    /// The engine is at fault.
    pub(crate) fn broken(what: impl Display) -> Self {
        log::error(format_args!("The calculation failed: {what}"));
        let what = "The scheduler failed while calculating this request; nothing was stored, and sending it again fails \
            the same way until the scheduler is fixed";
        Problem::new(ErrorCode::InternalError, what).into()
    }
}

impl From<Problem> for Refused {
    fn from(problem: Problem) -> Self {
        Self::Problem(problem)
    }
}

impl From<store::Failure> for Refused {
    fn from(failure: store::Failure) -> Self {
        Self::Unstored(failure)
    }
}

impl From<Failed> for Refused {
    fn from(failed: Failed) -> Self {
        match failed {
            Failed::Facts(problem) => problem.into(),
            Failed::Broken(what) => Self::broken(what),
        }
    }
}

impl From<Refused> for Reply {
    fn from(refused: Refused) -> Self {
        match refused {
            Refused::Problem(problem) => problem.into(),
            Refused::Busy(wait) => {
                let what = "Daily calculations ahead of this one would not finish in time; retry after the Retry-After \
                    seconds";
                let seconds = wait.as_millis().div_ceil(1000).clamp(1, 300).try_into().ok();
                Self { retry_after: seconds, ..Problem::new(ErrorCode::Busy, what).into() }
            }
            Refused::Unstored(failure) => unstored(&failure).into(),
            Refused::Stopped => {
                let what = "The scheduler was stopped before the calculation was done; send the request again";
                Problem::new(ErrorCode::CalculationUnavailable, what).into()
            }
        }
    }
}

impl From<Invalid> for Problem {
    fn from(Invalid(what): Invalid) -> Self {
        Self::new(ErrorCode::InvalidRequest, what)
    }
}

impl Declined {
    /// What a host is told that asked for such a document.
    pub(crate) fn reply<T: Document>(self) -> Reply {
        let problem = |code, what| Problem::new(code, what).into();
        match self {
            Self::Answered(status, body) => match Answer::<T>::read(status, &body) {
                Ok(answer) => Reply::new(status, &answer),
                Err(Invalid(what)) => failed(format_args!("a stored answer cannot be read: {what}")).into(),
            },
            Self::Taken => problem(ErrorCode::InvalidRequest, "requestId was already used with a different request"),
            Self::Running => problem(ErrorCode::Busy, "A request with this requestId is still running"),
            Self::Full(limit) => {
                let what = format!("This tenant already has {limit} daily calculations queued or running");
                Reply { retry_after: Some(30), ..Problem::new(ErrorCode::Busy, what).into() }
            }
            Self::Failed(failure) => unstored(&failure).into(),
        }
    }
}

/// What a host is told when the store fails.
pub(crate) fn unstored(failure: &store::Failure) -> Problem {
    match failure {
        store::Failure::Lost(what) => {
            log::warn(format_args!("Database unavailable: {what}"));
            let what =
                "The scheduler could not reach its database; send the same call again after the Retry-After seconds";
            Problem::new(ErrorCode::ServiceUnavailable, what)
        }
        store::Failure::Broken(what) => failed(what),
    }
}

/// What a host is told when the scheduler is at fault.
pub(crate) fn failed(what: impl Display) -> Problem {
    log::error(format_args!("A call failed: {what}"));
    let what = "The scheduler failed while handling this call; nothing was stored. Report it with the requestId rather \
        than retrying";
    Problem::new(ErrorCode::InternalError, what)
}
