//! The roads between the places of a day, from the routing service of its metro.
//!
//! Each road is fetched once for a map and then kept in the [store](Store) for 30 days. A map has an identity, which the
//! routing service checks with every call, so roads of two maps never end up in the same day.

use crate::context;
use crate::draft::{Point, Road};
use crate::http::{Base, Caller, Unanswered, get};
use crate::metrics::Counter;
use crate::store::{self, Drive, Store};
use axum::body::Bytes;
use axum::http::{Request, StatusCode, header};
use futures_util::future::try_join_all;
use http_body_util::Full;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

/// The most drives that the routing service takes at once.
const BATCH: usize = 256;
/// The most points that it draws a road through at once.
const POINTS: usize = 65;
/// How many of either are asked for at the same time, for all requests together.
const AT_ONCE: usize = 8;
/// How long the routing service may take for a batch, and to tell which map it has.
const PATIENCE: Duration = Duration::from_secs(10);
const MAP_PATIENCE: Duration = Duration::from_secs(5);
/// How long a replica that did not answer is only asked when no other does.
const REST: Duration = Duration::from_secs(5);

/// Why there are no roads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// No replica of the routing service gave a sound answer.
    Unavailable(Unanswered),
    /// The store failed.
    Store(store::Failure),
}

impl fmt::Display for Failure {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Unavailable(why) => why.fmt(formatter),
            Self::Store(why) => why.fmt(formatter),
        }
    }
}

impl From<Unanswered> for Failure {
    fn from(why: Unanswered) -> Self {
        Self::Unavailable(why)
    }
}

impl From<store::Failure> for Failure {
    fn from(why: store::Failure) -> Self {
        Self::Store(why)
    }
}

/// The roads for a day's drives.
#[derive(Debug)]
pub struct Found {
    /// The identity of the map that all of them are from.
    pub map: String,
    /// The road for each drive, or `None` where the map has none.
    pub roads: HashMap<Drive, Option<Road>>,
}

impl Found {
    /// The road from one point to another, if there is one and it was asked for.
    #[must_use]
    pub fn road(&self, from: Point, to: Point) -> Option<Road> {
        self.roads.get(&(from, to)).copied().flatten()
    }
}

/// The road from one point of a path to the next, with its line.
#[derive(Debug, Clone, PartialEq)]
pub struct Drawn {
    /// The road.
    pub road: Road,
    /// Its line, in degrees east and north as `GeoJSON` has them.
    pub line: Vec<[f64; 2]>,
}

/// The routing services of all metros.
#[derive(Debug)]
pub struct Roads {
    metros: BTreeMap<String, Metro>,
    token: Option<String>,
    caller: Caller,
    turns: Semaphore,
}

/// The routing service of one metro: replicas with the same map.
#[derive(Debug)]
pub struct Metro {
    replicas: Vec<Replica>,
    next: AtomicUsize,
    asked: Asks,
}

/// What was asked of a routing service, counted for each replica that was tried.
#[derive(Debug, Default)]
struct Asks {
    calls: Counter,
    drives: Counter,
    maps: Counter,
}

#[derive(Debug)]
struct Replica {
    base: Base,
    rests_until: Mutex<Option<Instant>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Health {
    ready: bool,
    routing_identity: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Asked<'a> {
    pairs: Vec<AskedPair>,
    expected_routing_identity: &'a str,
}

#[derive(Serialize)]
struct AskedPair {
    id: String,
    origin: Place,
    destination: Place,
}

#[derive(Serialize)]
struct Place {
    lat: f64,
    lng: f64,
}

impl From<Point> for Place {
    fn from(point: Point) -> Self {
        let (lat, lng) = point.degrees();
        Self { lat, lng }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AskedPath<'a> {
    points: Vec<Place>,
    expected_routing_identity: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    routing_identity: String,
    pairs: Vec<Pair>,
}

#[derive(Deserialize)]
struct Pair {
    id: String,
    leg: Leg,
}

#[derive(Deserialize)]
struct Leg {
    routable: bool,
    seconds: Option<i32>,
    meters: Option<i32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Path {
    routing_identity: String,
    legs: Vec<PathLeg>,
}

#[derive(Deserialize)]
struct PathLeg {
    seconds: i32,
    meters: i32,
    geometry: Geometry,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Geometry {
    LineString { coordinates: Vec<[f64; 2]> },
}

impl Metro {
    /// The replicas in the order to ask them: from the next one in turn, and those that rest last.
    fn order(&self) -> Vec<&Replica> {
        let (before, after) = self.replicas.split_at(self.next.fetch_add(1, Ordering::Relaxed) % self.replicas.len());
        let mut order: Vec<&Replica> = after.iter().chain(before).collect();
        order.sort_by_key(|replica| replica.rests());
        order
    }

    /// How many replicas there are, and how many of them answered when they were last asked or have rested since.
    #[must_use]
    pub fn replicas(&self) -> (usize, usize) {
        (self.replicas.len(), self.replicas.iter().filter(|replica| !replica.rests()).count())
    }

    /// How many calls for roads there were, for how many drives in all, and how many calls for the map's identity.
    #[must_use]
    pub fn asked(&self) -> [u64; 3] {
        [&self.asked.calls, &self.asked.drives, &self.asked.maps].map(Counter::count)
    }
}

impl Replica {
    fn rests(&self) -> bool {
        self.rests_until.lock().expect("no panic with the lock").is_some_and(|until| until > Instant::now())
    }
}

impl Roads {
    /// The routing services of these metros, which want to see this token.
    #[must_use]
    pub fn new(metros: BTreeMap<String, Vec<Base>>, token: Option<String>, caller: Caller) -> Self {
        let replica = |base| Replica { base, rests_until: Mutex::new(None) };
        let metro = |bases: Vec<Base>| Metro {
            replicas: bases.into_iter().map(replica).collect(),
            next: AtomicUsize::new(0),
            asked: Asks::default(),
        };
        let metros = metros.into_iter().map(|(id, bases)| (id, metro(bases))).collect();
        Self { metros, token, caller, turns: Semaphore::new(AT_ONCE) }
    }

    /// Every metro that has a routing service, by its ID.
    pub fn metros(&self) -> impl Iterator<Item = (&str, &Metro)> {
        self.metros.iter().map(|(id, metro)| (id.as_str(), metro))
    }

    /// The metro of this ID.
    #[must_use]
    pub fn metro(&self, id: &str) -> Option<&Metro> {
        self.metros.get(id)
    }

    /// The identity of the map that a metro's routing service has now.
    ///
    /// # Errors
    /// When no replica is ready.
    pub async fn map(&self, metro: &Metro) -> Result<String, Unanswered> {
        let ready = |health: Health| {
            let ready = health.ready && !health.routing_identity.trim().is_empty();
            if ready { Ok(health.routing_identity) } else { Err(Unanswered::Refused(StatusCode::SERVICE_UNAVAILABLE)) }
        };
        let request = |base: &Base| {
            metro.asked.maps.add(1);
            get(&format!("{base}/health"))
        };
        self.ask(metro, MAP_PATIENCE, request, ready).await
    }

    /// The roads for these drives, from the store or else from the routing service.
    ///
    /// # Errors
    /// When one of them cannot be had.
    pub async fn between(&self, store: &Store, metro: &Metro, drives: HashSet<Drive>) -> Result<Found, Failure> {
        let map = self.map(metro).await?;
        // In the order in which the store keeps them.
        let mut drives: Vec<Drive> = drives.into_iter().collect();
        drives.sort_unstable();
        let mut roads = store.roads(&map, &drives).await?;
        let needed = drives.len();
        drives.retain(|drive| !roads.contains_key(drive));
        context::roads(needed, drives.len());
        let batches = drives.chunks(BATCH).map(|batch| self.fetch(store, metro, &map, batch));
        roads.extend(try_join_all(batches).await?.into_iter().flatten());
        Ok(Found { map, roads })
    }

    async fn fetch(
        &self,
        store: &Store,
        metro: &Metro,
        map: &str,
        batch: &[Drive],
    ) -> Result<Vec<(Drive, Option<Road>)>, Failure> {
        let _turn = self.turns.acquire().await.expect("never closed");
        let pairs = batch.iter().enumerate().map(|(index, &(from, to))| AskedPair {
            id: index.to_string(),
            origin: from.into(),
            destination: to.into(),
        });
        let asked = body(&Asked { pairs: pairs.collect(), expected_routing_identity: map });
        let request = |base: &Base| {
            metro.asked.calls.add(1);
            metro.asked.drives.add(batch.len());
            self.post(base, "/internal/legs", &asked)
        };
        let roads = |answer| sound(answer, map, batch).ok_or(Unanswered::Malformed);
        let roads = self.ask(metro, PATIENCE, request, roads).await?;
        store.keep_roads(map, &roads).await?;
        Ok(roads)
    }

    /// The roads along a path on this map, from each of its points to the next.
    ///
    /// # Errors
    /// When they cannot be had. It is [refused](Unanswered::Refused) as unprocessable when no road leads along the path.
    pub async fn along(&self, metro: &Metro, map: &str, path: &[Point]) -> Result<Vec<Drawn>, Unanswered> {
        // Each part begins where the one before it ends.
        let parts = (1..path.len()).step_by(POINTS - 1).map(|to| &path[to - 1..path.len().min(to - 1 + POINTS)]);
        let drawn = try_join_all(parts.map(|part| self.draw(metro, map, part))).await?;
        Ok(drawn.into_iter().flatten().collect())
    }

    async fn draw(&self, metro: &Metro, map: &str, path: &[Point]) -> Result<Vec<Drawn>, Unanswered> {
        let _turn = self.turns.acquire().await.expect("never closed");
        let points = path.iter().map(|&point| point.into()).collect();
        let asked = body(&AskedPath { points, expected_routing_identity: map });
        let request = |base: &Base| self.post(base, "/internal/route", &asked);
        let drawn = |answer| drawn(answer, map, path.len() - 1).ok_or(Unanswered::Malformed);
        self.ask(metro, PATIENCE, request, drawn).await
    }

    fn post(&self, base: &Base, operation: &str, body: &Bytes) -> Request<Full<Bytes>> {
        let mut request = Request::post(format!("{base}{operation}")).header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = &self.token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        request.body(Full::new(body.clone())).expect("a URL and a token without spaces")
    }

    /// Sends a request to the replicas of a metro until one of them has a sound answer.
    async fn ask<T: DeserializeOwned, U>(
        &self,
        metro: &Metro,
        patience: Duration,
        request: impl Fn(&Base) -> Request<Full<Bytes>>,
        sound: impl Fn(T) -> Result<U, Unanswered>,
    ) -> Result<U, Unanswered> {
        let mut why = Unanswered::Unreachable;
        for replica in metro.order() {
            match self.caller.read(request(&replica.base), patience).await.and_then(&sound) {
                Ok(answer) => return Ok(answer),
                // The replica is well and the request is not, so the others would say the same.
                Err(refused @ Unanswered::Refused(StatusCode::UNPROCESSABLE_ENTITY)) => return Err(refused),
                Err(failed) => why = failed,
            }
            *replica.rests_until.lock().expect("no panic with the lock") = Some(Instant::now() + REST);
        }
        Err(why)
    }
}

fn body(asked: &impl Serialize) -> Bytes {
    serde_json::to_vec(asked).expect("always JSON").into()
}

/// The roads of a path with this many legs, unless the answer is for another map or another path.
fn drawn(answer: Path, map: &str, legs: usize) -> Option<Vec<Drawn>> {
    if answer.routing_identity != map || answer.legs.len() != legs {
        return None;
    }
    let drawn = answer.legs.into_iter().map(|PathLeg { seconds, meters, geometry }| {
        let Geometry::LineString { coordinates: line } = geometry;
        let on_earth = line.iter().all(|[lng, lat]| lng.abs() <= 180.0 && lat.abs() <= 90.0);
        let road = Road::new(Some(seconds), Some(meters))?;
        (line.len() >= 2 && on_earth).then_some(Drawn { road, line })
    });
    drawn.collect()
}

/// The road for each drive of the batch, unless the answer is for another map or not for exactly these drives.
fn sound(answer: Answer, map: &str, batch: &[Drive]) -> Option<Vec<(Drive, Option<Road>)>> {
    if answer.routing_identity != map || answer.pairs.len() != batch.len() {
        return None;
    }
    let mut roads = vec![None; batch.len()];
    for Pair { id, leg } in answer.pairs {
        let road = if leg.routable { Some(Road::new(leg.seconds, leg.meters)?) } else { None };
        if roads.get_mut(id.parse::<usize>().ok()?)?.replace(road).is_some() {
            return None;
        }
    }
    batch.iter().zip(roads).map(|(drive, road)| Some((*drive, road?))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn metro(replicas: &[&str]) -> Metro {
        let bases = replicas.iter().map(|url| Base::parse(url).expect("a URL")).collect();
        let roads = Roads::new(BTreeMap::from([("omaha".into(), bases)]), None, Caller::default());
        roads.metros.into_values().next().expect("one metro")
    }

    fn order(metro: &Metro) -> String {
        metro.order().iter().map(|replica| replica.base.to_string()).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn takes_replicas_in_turn_and_those_that_failed_last() {
        let metro = metro(&["http://a", "http://b", "http://c"]);
        let orders = ["http://a http://b http://c", "http://b http://c http://a", "http://c http://a http://b"];
        for wanted in orders.iter().chain(&orders) {
            assert_eq!(order(&metro), *wanted);
        }
        *metro.replicas[0].rests_until.lock().expect("a lock") = Some(Instant::now() + REST);
        for wanted in ["http://b http://c http://a", "http://b http://c http://a", "http://c http://b http://a"] {
            assert_eq!(order(&metro), wanted);
        }
        assert_eq!(metro.replicas(), (3, 2));
        *metro.replicas[0].rests_until.lock().expect("a lock") = Some(Instant::now());
        assert_eq!(metro.replicas(), (3, 3));
    }

    #[test]
    fn takes_only_an_answer_for_exactly_the_drives_it_asked_for() {
        let (a, b) = (Point::new(41.25, -96.01), Point::new(41.3, -96.1));
        let batch = [(a, b), (b, a)];
        let read = |pairs: &str| {
            let answer = format!(r#"{{"routingIdentity":"map","pairs":[{pairs}],"more":1}}"#);
            sound(serde_json::from_str(&answer).ok()?, "map", &batch)
        };
        let (there, back) = (
            r#"{"id":"0","leg":{"routable":true,"seconds":600,"meters":3000}}"#,
            r#"{"id":"1","leg":{"routable":false,"seconds":null,"meters":null}}"#,
        );
        let roads = vec![((a, b), Some(Road { seconds: 600, meters: 3000 })), ((b, a), None)];
        assert_eq!(read(&format!("{there},{back}")).as_ref(), Some(&roads));
        assert_eq!(read(&format!("{back},{there}")), Some(roads));
        let wrong = |old: &str, new: &str| format!("{},{back}", there.replace(old, new));
        for pairs in [
            there.into(),
            format!("{there},{there}"),
            format!("{there},{back},{back}"),
            wrong(r#""0""#, r#""2""#),
            wrong(r#""0""#, r#""a""#),
            wrong("600", "null"),
            wrong("600", "-1"),
            wrong("600", "0.5"),
            wrong("3000", r#""3000""#),
            wrong("true", "1"),
        ] {
            assert_eq!(read(&pairs), None, "{pairs}");
        }
        let other = Answer { routing_identity: "other".into(), pairs: vec![] };
        assert!(sound(other, "map", &[]).is_none());
    }

    #[test]
    fn takes_only_a_line_for_every_road_of_the_path() {
        let read = |map: &str, legs: &str| {
            let answer = format!(r#"{{"routingIdentity":"{map}","legs":[{legs}],"more":1}}"#);
            drawn(serde_json::from_str(&answer).ok()?, "map", 2)
        };
        let leg = r#"{"seconds":600,"meters":3000,"geometry":{"type":"LineString","coordinates":[[-96.01,41.25],[-180,90]]}}"#;
        let road = Drawn { road: Road { seconds: 600, meters: 3000 }, line: vec![[-96.01, 41.25], [-180.0, 90.0]] };
        assert_eq!(read("map", &format!("{leg},{leg}")), Some(vec![road.clone(), road]));
        assert_eq!(read("other", &format!("{leg},{leg}")), None);
        assert_eq!(read("map", leg), None);
        assert_eq!(read("map", &format!("{leg},{leg},{leg}")), None);
        for (old, new) in [
            ("600", "-1"),
            ("600", "null"),
            ("3000", "0.5"),
            ("LineString", "Point"),
            (",[-180,90]", ""),
            ("[-96.01,41.25],[-180,90]", ""),
            ("-180", "-180.1"),
            ("-180", "180.1"),
            ("90", "90.1"),
            ("90", "-90.1"),
            ("90", "null"),
            ("90]", "90,250]"),
        ] {
            assert!(leg.contains(old), "{old}");
            assert_eq!(read("map", &format!("{leg},{}", leg.replacen(old, new, 1))), None, "{new} for {old}");
        }
    }
}
