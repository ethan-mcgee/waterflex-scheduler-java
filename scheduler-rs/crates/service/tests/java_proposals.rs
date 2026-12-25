//! Every made-up request in `fixtures/proposals.jsonl` gets the answer that the Java scheduler gives it: the same routes
//! and texts, the same refusals and the same digest of what was read. Java's `ProposalFixtureTest` keeps the file equal to
//! what Java answers when its search only finds the current routes again.

mod made_up;

use engine::daily::{Effort, current};
use engine::day::Day;
use engine::problem::Problem as Tables;
use engine::replan::with_absence;
use engine::search::Limits;
use made_up::{lines, points, rightly_refused, road};
use serde::Deserialize;
use service::answer::{Decision, Document, ErrorCode, Problem, Proposal};
use service::calculate::{Failed, calculate, frozen};
use service::draft::Draft;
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
    let now = Instant::parse("2026-10-11T12:00:00Z").expect("an instant");
    if let Some(problem) = frozen(request.date(), &request.snapshot.time_zone, now) {
        return refused(digest, problem);
    }
    let points = points(request.snapshot.addresses());
    let draft = Draft::new(&request.snapshot, request.date(), &points);
    let drives = draft.drives();
    let day = draft.day(|from, to| {
        assert!(drives.contains(&(from, to)), "{}: {from}>{to} was not asked for", case.name);
        road(from, to)
    });
    let limits = Limits { iterations: Some(20), ..Limits::default() };
    let effort = Effort { cost: limits, fairness: Some(limits), ..Effort::default() };
    match calculate(&request, &draft, &day, PROPOSAL.into(), &effort, &AtomicBool::new(false)) {
        Ok(found) => {
            assert_eq!(json::read(&stored(&found), Proposal::read), Ok(found.clone()), "{}", case.name);
            // How long everybody can work is about the day and not about the routes. Only a repair that is found changes it.
            let java = json::read(&case.answer, Proposal::read).ok();
            if let Some(java) = java.filter(|java| !case.repair || java.decision == found.decision) {
                assert_eq!(regular(&found), regular(&java), "{}", case.name);
            }
            let text = json::write(&unimproved(case, &request, &draft, &day).unwrap_or(found.clone()));
            Answer { digest, status: 201, text, reason: Some(found.reason) }
        }
        Err(Failed::Facts(problem)) => refused(digest, problem),
        Err(Failed::Broken(what)) => panic!("{}: {what}", case.name),
    }
}

/// The minutes that everybody has for paid work.
fn regular(proposal: &Proposal) -> Vec<Option<i64>> {
    proposal.routes.iter().map(|route| route.load.map(|load| load.regular_minutes)).collect()
}

/// The proposal as the database gives it back, which keeps an object's fields in another order.
fn stored(proposal: &Proposal) -> String {
    serde_json::from_str::<serde_json::Value>(&json::write(proposal)).expect("JSON").to_string()
}

/// The answer with the decision that Java gave and the current routes, or with a repair that it took the same visits
/// around the time off. `None` when there is nothing to plan.
fn unimproved(case: &Case, request: &Request, draft: &Draft, day: &Day) -> Option<Proposal> {
    let java = json::read(&case.answer, Proposal::read).ok().filter(|_| !draft.stops().is_empty())?;
    let taken = request.absence().filter(|_| java.decision == Decision::Improved);
    let changed = taken.map(|absence| {
        let technician = draft.position(&absence.technician_id).expect("a technician of the day");
        with_absence(day, technician, draft.off(&absence.window)).expect("a valid day")
    });
    let day = changed.as_ref().unwrap_or(day);
    let own = current(day, &Tables::new(day).expect("a valid day")).expect("routes that hold");
    Some(draft.proposal(request, PROPOSAL.into(), (java.decision, &java.reason), (day, &own), None))
}

#[test]
fn answers_every_request_as_java_does() {
    let text = lines("proposals.jsonl");
    let (mut asked, mut wrong, mut statuses) = (0, Vec::new(), BTreeSet::new());
    let (mut ours, mut javas) = (BTreeSet::new(), BTreeSet::new());
    for line in text.lines() {
        let case: Case = serde_json::from_str(line).expect("a fixture");
        let Answer { digest, status, text, reason } = answer(&case);
        let same = if status == 400 {
            rightly_refused(case.status, &text)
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
