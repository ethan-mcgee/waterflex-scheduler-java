#![allow(dead_code, reason = "each test file uses its own part")]
//! The roads and addresses that Java's `MadeUpRequests` makes up for its fixtures, and what the tests against them have in
//! common.

use service::answer::{ErrorCode, Problem};
use service::draft::{Point, Road};
use service::facts::Address;
use service::json;
use std::collections::HashMap;

/// The number that Java makes from a text.
pub fn number(text: &str, limit: u32) -> i64 {
    let hash = text.bytes().fold(0x811c_9dc5_u32, |hash, byte| (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193));
    i64::from(hash % limit)
}

/// The road between two points; one in a hundred is missing.
pub fn road(from: Point, to: Point) -> Option<Road> {
    let pair = format!("{from}>{to}");
    let missing = number(&format!("{pair}?"), 100) == 0;
    (!missing).then(|| Road { seconds: 60 + number(&pair, 1500), meters: 500 + number(&format!("{pair}m"), 30_000) })
}

/// Where these addresses are. One whose street has no number is not found.
pub fn points<'a>(addresses: impl Iterator<Item = &'a Address>) -> HashMap<Address, Point> {
    addresses.filter_map(|address| Some((address.clone(), locate(address)?))).collect()
}

/// Where an address is, unless its street has no number.
fn locate(address: &Address) -> Option<Point> {
    let line = &address.line1;
    let degrees =
        |from: i32, text: &str| f64::from(from + i32::try_from(number(text, 50_000)).expect("a small number")) / 1e5;
    let point = || Point::new(degrees(4_100_000, line), -degrees(9_600_000, &format!("{line}{}", address.postal_code)));
    line.starts_with(|first: char| first.is_ascii_digit()).then(point)
}

/// The lines of a fixture file, or of another one that is named in the environment, such as a larger set written for one
/// run.
pub fn lines(file: &str) -> String {
    let committed = format!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/{}"), file);
    let file = std::env::var("ENGINE_FIXTURES").unwrap_or(committed);
    std::fs::read_to_string(&file).expect("the fixture file")
}

/// Whether a request that this service refuses with this answer is refused by Java too, which gave it this status and has
/// its own words for most faults. Java takes a few values of a type that the contract does not allow: a number or a truth
/// value for a text, spaces around a name, a date or an instant, an instant as a number of seconds, and a blank text for a
/// number that may be missing.
pub fn rightly_refused(java: u16, answer: &str) -> bool {
    let problem = json::read(answer, Problem::read).expect("a problem");
    problem.error == ErrorCode::InvalidRequest && (java == 400 || problem.message.starts_with("Expected "))
}
