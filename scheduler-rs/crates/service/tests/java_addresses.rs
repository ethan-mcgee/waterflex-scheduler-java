//! Every made-up address in `fixtures/addresses.jsonl` is read, asked for and found as the Java scheduler does it. Java's
//! `AddressFixtureTest` keeps the file equal to what Java makes of the same Nominatim answers.

mod common;

use axum::Router;
use axum::extract::{RawQuery, State};
use axum::routing::get;
use serde::Deserialize;
use service::facts::Address;
use service::http::{Caller, Unanswered};
use service::places::Places;
use service::street::{normal, split};
use std::collections::BTreeMap;
use std::iter::once;
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    line1: String,
    city: String,
    state: String,
    postal_code: String,
    /// What the line is read as, and the street in its one spelling.
    house: Option<String>,
    street: String,
    normal: String,
    /// What Nominatim answers to the first, second and third search, and the searches it was sent.
    answers: [String; 3],
    asked: Vec<BTreeMap<String, String>>,
    /// Where the house is, unless it was not found or the lookup was given up.
    point: Option<String>,
    refused: Option<String>,
}

/// What the stub answers, and what it was asked.
#[derive(Default)]
struct Nominatim {
    answers: Vec<String>,
    asked: Vec<BTreeMap<String, String>>,
}

/// The names and values of a URL's query.
fn query(text: &str) -> BTreeMap<String, String> {
    let decoded = |text: &str| {
        let mut parts = text.split('%');
        let mut bytes: Vec<u8> = parts.next().unwrap_or_default().replace('+', " ").into_bytes();
        for part in parts {
            bytes.push(u8::from_str_radix(&part[..2], 16).expect("a byte in hexadecimal digits"));
            bytes.extend(part[2..].replace('+', " ").bytes());
        }
        String::from_utf8(bytes).expect("a text")
    };
    text.split('&')
        .filter_map(|pair| pair.split_once('='))
        .map(|(name, value)| (decoded(name), decoded(value)))
        .collect()
}

async fn search(State(nominatim): State<Arc<Mutex<Nominatim>>>, RawQuery(sent): RawQuery) -> String {
    let mut nominatim = nominatim.lock().expect("a lock");
    let answer = nominatim.answers[nominatim.asked.len().min(2)].clone();
    nominatim.asked.push(query(&sent.expect("a query")));
    answer
}

#[tokio::test]
async fn finds_the_houses_that_java_finds() {
    let fixtures = std::env::var("ADDRESS_FIXTURES").map_or_else(
        |_| include_str!("../../../fixtures/addresses.jsonl").to_owned(),
        |path| std::fs::read_to_string(path).expect("fixtures"),
    );
    let mut lines = fixtures.lines();
    let endings: BTreeMap<String, String> =
        serde_json::from_str(lines.next().expect("the endings of street names")).expect("a map");
    assert!(endings.len() > 350);
    for (spelling, street) in endings {
        assert_eq!(normal(&format!("Main {spelling}")), street);
    }
    let nominatim = Arc::new(Mutex::new(Nominatim::default()));
    let router = Router::new().route("/search", get(search)).with_state(nominatim.clone());
    let places = Places::new(Some(common::serve(router).await), Caller::default());
    let mut found = 0;
    for line in lines {
        let case: Case = serde_json::from_str(line).expect("a case");
        let name = &case.name;
        assert_eq!(split(&case.line1), (case.house, case.street.clone()), "{name}");
        assert_eq!(normal(&case.street), case.normal, "{name}");
        let Case { line1, city, state, postal_code, .. } = case;
        let address = Address { line1, line2: None, city, state, postal_code };
        *nominatim.lock().expect("a lock") = Nominatim { answers: case.answers.into(), asked: Vec::new() };
        let points = places.find(once(&address)).await;
        let point = points.map(|points| points.get(&address).map(ToString::to_string));
        let wanted = match case.refused.as_deref() {
            None => Ok(case.point),
            Some("Address lookup returned invalid data") => Err(Unanswered::Malformed),
            Some(why) => panic!("{name}: Java says {why}"),
        };
        assert_eq!(point, wanted, "{name}");
        assert_eq!(nominatim.lock().expect("a lock").asked, case.asked, "{name}");
        found += usize::from(matches!(wanted, Ok(Some(_))));
    }
    assert!(found > 50, "{found} houses");
}

#[tokio::test]
async fn asks_nobody_without_a_nominatim_and_for_each_address_once() {
    let address = |line1: &str| Address {
        line1: line1.into(),
        line2: None,
        city: "Omaha".into(),
        state: "NE".into(),
        postal_code: "68130".into(),
    };
    let (house, other, corner) = (address("7 Main St"), address("8 Main St"), address("Main St and 72nd St"));
    let nobody = Places::new(None, Caller::default());
    assert!(nobody.find(once(&house)).await.expect("no lookup").is_empty() && nobody.ready().is_none());
    let nominatim = Arc::new(Mutex::new(Nominatim { answers: vec!["[]".into(); 3], asked: Vec::new() }));
    let router = Router::new().route("/search", get(search)).route("/status", get(async || "OK"));
    let base = common::serve(router.with_state(nominatim.clone())).await;
    let places = Places::new(Some(base), Caller::default());
    assert_eq!(places.ready().expect("a Nominatim").await, Ok(()));
    assert!(places.find([&house, &corner, &house, &other, &house].into_iter()).await.expect("answers").is_empty());
    // Three searches for each of the two houses, and none for the corner.
    assert_eq!(nominatim.lock().expect("a lock").asked.len(), 6);
}
