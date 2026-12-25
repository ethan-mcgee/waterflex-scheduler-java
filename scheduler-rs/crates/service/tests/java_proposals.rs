//! Every made-up request in `fixtures/proposals.jsonl` gets the answer that the Java scheduler gives it: the same routes
//! and texts, the same refusals and the same digest of what was read. Java's `ProposalFixtureTest` keeps the file equal to
//! what Java answers when its search only finds the current routes again.

use engine::daily::{Effort, current};
use engine::day::Day;
use engine::problem::Problem as Tables;
use engine::replan::with_absence;
use engine::search::Limits;
use serde::Deserialize;
use service::answer::{Decision, ErrorCode, Problem, Proposal};
use service::calculate::{Failed, calculate, frozen};
use service::draft::{Draft, Point, Road};
use service::facts::Address;
use service::json;
use service::request::{Operation, Request, digest};
use service::time::Instant;
use std::collections::BTreeSet;
use std::sync::atomic::AtomicBool;

const PROPOSAL: &str = "prop-00000000-0000-4000-8000-000000000000";

#[derive(Deserialize)]
struct Case {
    name: String,
    repair: bool,
    body: String,
    /// Of the request in its canonical form, unless it was refused.
    digest: Option<String>,
    status: u16,
    answer: String,
}

/// The number that Java's test makes from a text, for the same made-up roads and addresses.
fn number(text: &str, limit: u32) -> i64 {
    let hash = text.bytes().fold(0x811c_9dc5_u32, |hash, byte| (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193));
    i64::from(hash % limit)
}

fn road(from: Point, to: Point) -> Option<Road> {
    let pair = format!("{from}>{to}");
    let missing = number(&format!("{pair}?"), 100) == 0;
    (!missing).then(|| Road { seconds: 60 + number(&pair, 1500), meters: 500 + number(&format!("{pair}m"), 30_000) })
}

fn locate(address: &Address) -> Option<Point> {
    let line = &address.line1;
    let degrees =
        |from: i32, text: &str| f64::from(from + i32::try_from(number(text, 50_000)).expect("a small number")) / 1e5;
    let point = || Point::new(degrees(4_100_000, line), -degrees(9_600_000, &format!("{line}{}", address.postal_code)));
    line.starts_with(|first: char| first.is_ascii_digit()).then(point)
}

struct Answer {
    digest: Option<String>,
    status: u16,
    text: String,
    /// The reason of what this service's own search found.
    reason: Option<String>,
}

/// What the service answers when a search only finds the current routes.
fn answer(case: &Case) -> Answer {
    let refused = |digest, problem: Problem| {
        let text = json::write(&problem);
        assert_eq!(json::read(&text, Problem::read), Ok(problem.clone()), "{}", case.name);
        Answer { digest, status: problem.error.status(), text, reason: None }
    };
    let operation = if case.repair { Operation::RepairProposal } else { Operation::DailyProposal };
    let request = match Request::read(operation, &case.body) {
        Ok(request) => request,
        Err(json::Invalid(what)) => return refused(None, Problem::new(ErrorCode::InvalidRequest, what)),
    };
    let digest = Some(digest(&json::write(&request)));
    if let Some(problem) = frozen(&request, Instant::parse("2026-10-11T12:00:00Z").expect("an instant")) {
        return refused(digest, problem);
    }
    let draft = Draft::new(&request, locate);
    let drives = draft.drives();
    let day = draft.day(|from, to| {
        assert!(drives.contains(&(from, to)), "{}: {from}>{to} was not asked for", case.name);
        road(from, to)
    });
    let limits = Limits { iterations: Some(20), ..Limits::default() };
    let effort = Effort { cost: limits, fairness: Some(limits), ..Effort::default() };
    match calculate(&draft, &day, PROPOSAL.into(), &effort, &AtomicBool::new(false)) {
        Ok(found) => {
            assert_eq!(json::read(&stored(&found), Proposal::read), Ok(found.clone()), "{}", case.name);
            let text = json::write(&unimproved(case, &draft, &day).unwrap_or(found.clone()));
            Answer { digest, status: 201, text, reason: Some(found.reason) }
        }
        Err(Failed::Facts(problem)) => refused(digest, problem),
        Err(Failed::Broken(what)) => panic!("{}: {what}", case.name),
    }
}

/// The proposal as the database gives it back, which keeps an object's fields in another order.
fn stored(proposal: &Proposal) -> String {
    serde_json::from_str::<serde_json::Value>(&json::write(proposal)).expect("JSON").to_string()
}

/// The answer with the decision that Java gave and the current routes, or with a repair that it took the same visits
/// around the time off. `None` when there is nothing to plan.
fn unimproved(case: &Case, draft: &Draft, day: &Day) -> Option<Proposal> {
    let java = json::read(&case.answer, Proposal::read).ok().filter(|_| !draft.is_empty())?;
    let taken = draft.request().absence().filter(|_| java.decision == Decision::Improved);
    let changed = taken.map(|absence| {
        let technician = draft.position(&absence.technician_id).expect("a technician of the day");
        with_absence(day, technician, draft.off(&absence.window)).expect("a valid day")
    });
    let day = changed.as_ref().unwrap_or(day);
    let own = current(day, &Tables::new(day).expect("a valid day")).expect("routes that hold");
    Some(draft.proposal(PROPOSAL.into(), java.decision, &java.reason, &own, None))
}

/// Whether a request that this service refuses is refused by Java too, which has its own words for most faults. Java
/// takes a few values of a type that the contract does not allow: a number or a truth value for a text, spaces around a
/// name, a date or an instant, an instant as a number of seconds, and a blank text for a number that may be missing.
fn rightly_refused(case: &Case, answer: &str) -> bool {
    let problem = json::read(answer, Problem::read).expect("a problem");
    problem.error == ErrorCode::InvalidRequest && (case.status == 400 || problem.message.starts_with("Expected "))
}

#[test]
fn answers_every_request_as_java_does() {
    // Another file, such as a larger set written for one run, can be named in the environment.
    let committed = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/proposals.jsonl");
    let file = std::env::var("ENGINE_FIXTURES").unwrap_or_else(|_| committed.into());
    let text = std::fs::read_to_string(&file).expect("the fixture file");
    let (mut asked, mut wrong, mut statuses) = (0, Vec::new(), BTreeSet::new());
    let (mut ours, mut javas) = (BTreeSet::new(), BTreeSet::new());
    for line in text.lines() {
        let case: Case = serde_json::from_str(line).expect("a fixture");
        let Answer { digest, status, text, reason } = answer(&case);
        let same = if status == 400 {
            rightly_refused(&case, &text)
        } else {
            (&digest, status, &text) == (&case.digest, case.status, &case.answer)
        };
        asked += 1;
        statuses.insert(status);
        ours.extend(reason);
        javas.extend(json::read(&case.answer, Proposal::read).map(|proposal| proposal.reason));
        if !same {
            let Case { name, body, digest: java, status: code, answer, .. } = case;
            let digests = digest == java;
            wrong.push(format!("{name} {body}\n java {code} {answer}\n rust {status} {text}\n same digest: {digests}"));
        }
    }
    assert!(wrong.is_empty(), "{} of {asked} answers differ:\n{}", wrong.len(), wrong.join("\n"));
    assert_eq!(statuses, BTreeSet::from([201, 400, 422]));
    assert!(ours.is_subset(&javas), "Java never says {:?}", ours.difference(&javas));
}
