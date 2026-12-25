//! Where an address is, asked of the scheduler's own Nominatim.
//!
//! Only the exact house counts. A street without the house, or two houses for one address, is no answer: a technician who
//! is sent to a guess costs more than a day that has to be planned by hand.

use crate::draft::Point;
use crate::facts::Address;
use crate::http::{Base, Caller, Unanswered, get};
use crate::street;
use futures_util::future::try_join_all;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::sync::Semaphore;

/// How long the lookup of one address may take, with all its searches.
const PATIENCE: Duration = Duration::from_secs(8);
/// How many addresses are looked up at the same time, for all requests together.
const AT_ONCE: usize = 4;

/// The states by their letters.
const STATES: &str = "AL alabama, AK alaska, AZ arizona, AR arkansas, CA california, CO colorado, CT connecticut, \
    DE delaware, FL florida, GA georgia, HI hawaii, ID idaho, IL illinois, IN indiana, IA iowa, KS kansas, KY kentucky, \
    LA louisiana, ME maine, MD maryland, MA massachusetts, MI michigan, MN minnesota, MS mississippi, MO missouri, \
    MT montana, NE nebraska, NV nevada, NH new hampshire, NJ new jersey, NM new mexico, NY new york, \
    NC north carolina, ND north dakota, OH ohio, OK oklahoma, OR oregon, PA pennsylvania, RI rhode island, \
    SC south carolina, SD south dakota, TN tennessee, TX texas, UT utah, VT vermont, VA virginia, WA washington, \
    WV west virginia, WI wisconsin, WY wyoming, DC district of columbia";

/// Finds addresses, or no address when the scheduler has no Nominatim.
#[derive(Debug)]
pub struct Places {
    nominatim: Option<Base>,
    caller: Caller,
    turns: Semaphore,
}

#[derive(Deserialize)]
struct Found {
    lat: String,
    lon: String,
    address: Details,
}

#[derive(Deserialize)]
struct Details {
    house_number: Option<String>,
    road: Option<String>,
    state: Option<String>,
    postcode: Option<String>,
    country_code: Option<String>,
}

impl Places {
    /// Finds addresses with this Nominatim.
    #[must_use]
    pub fn new(nominatim: Option<Base>, caller: Caller) -> Self {
        Self { nominatim, caller, turns: Semaphore::new(AT_ONCE) }
    }

    /// Whether Nominatim is ready, or `None` when there is none to ask.
    #[must_use]
    pub fn ready(&self) -> Option<impl Future<Output = Result<(), Unanswered>>> {
        let status = get(&format!("{}/status", self.nominatim.as_ref()?));
        Some(async move { self.caller.send(status, PATIENCE).await.map(drop) })
    }

    /// Where these addresses are, each of which is asked for once. One that is not in the answer was not found for
    /// certain.
    ///
    /// # Errors
    /// When Nominatim did not answer or not as it should, so that another try can find more.
    pub async fn find(&self, addresses: impl Iterator<Item = &Address>) -> Result<HashMap<Address, Point>, Unanswered> {
        let Some(base) = &self.nominatim else { return Ok(HashMap::new()) };
        let addresses: HashSet<&Address> = addresses.collect();
        let points = try_join_all(addresses.iter().map(|address| self.look_up(base, address))).await?;
        let found = addresses.into_iter().cloned().zip(points);
        Ok(found.filter_map(|(address, point)| Some((address, point?))).collect())
    }

    async fn look_up(&self, base: &Base, address: &Address) -> Result<Option<Point>, Unanswered> {
        let _turn = self.turns.acquire().await.expect("never closed");
        tokio::time::timeout(PATIENCE, self.house(base, address)).await.unwrap_or(Err(Unanswered::Late))
    }

    async fn house(&self, base: &Base, address: &Address) -> Result<Option<Point>, Unanswered> {
        let (Some(house), street) = street::split(&address.line1) else { return Ok(None) };
        let line = format!("{house} {street}");
        // The map can lack the state, and use another city than the mail does. The ZIP code has to agree every time.
        let (city, state) = (("city", address.city.as_str()), ("state", address.state.as_str()));
        for more in [&[city, state][..], &[city], &[]] {
            let mut url = format!("{base}/search?format=jsonv2&addressdetails=1&limit=5&country=United+States");
            for (name, value) in
                [("street", line.as_str()), ("postalcode", zip(&address.postal_code))].iter().chain(more)
            {
                url.extend(["&", name, "=", &encoded(value)]);
            }
            let results: Vec<Found> = self.caller.read(get(&url), PATIENCE).await?;
            let read = |found: &Found| Some((found.degrees()?, found.is(address, &street, &house)));
            let results = results.iter().map(read).collect::<Option<Vec<_>>>().ok_or(Unanswered::Malformed)?;
            let mut houses = results.into_iter().filter(|(_, exact)| *exact).map(|(degrees, _)| degrees);
            if let Some((lat, lng)) = houses.next() {
                return Ok(houses.all(|other| other == (lat, lng)).then(|| Point::new(lat, lng)));
            }
        }
        Ok(None)
    }
}

impl Found {
    /// The degrees north and east, unless one of them is none.
    fn degrees(&self) -> Option<(f64, f64)> {
        let degrees = |text: &str, most: f64| text.trim().parse().ok().filter(|degrees: &f64| degrees.abs() <= most);
        degrees(&self.lat, 90.0).zip(degrees(&self.lon, 180.0))
    }

    /// Whether this is the house: its number, street, ZIP code and country, and the state if one is given.
    fn is(&self, address: &Address, street: &str, house: &str) -> bool {
        let Details { house_number, road, state, postcode, country_code } = &self.address;
        let letters = address.state.trim().to_uppercase();
        let mut states = STATES.split(", ").filter_map(|state| state.split_once(' '));
        let name = states.find(|(code, _)| *code == letters).map_or(address.state.as_str(), |(_, name)| name);
        house_number.as_ref().is_some_and(|number| street::normal_house(number) == house)
            && road.as_ref().is_some_and(|road| street::normal(road) == street::normal(street))
            && postcode.as_ref().is_some_and(|postcode| zip(postcode) == zip(&address.postal_code))
            && country_code.as_ref().is_some_and(|country| words(country) == "us")
            && state.as_ref().is_none_or(|state| [name, &address.state].iter().any(|name| words(state) == words(name)))
    }
}

/// The five digits of a ZIP code that a longer one begins with.
fn zip(text: &str) -> &str {
    let text = text.trim();
    text.char_indices().nth(5).map_or(text, |(end, _)| &text[..end])
}

/// The words of a name in lowercase.
fn words(name: &str) -> String {
    let name = name.to_lowercase();
    let words = name.split(|character: char| !character.is_ascii_alphanumeric()).filter(|word| !word.is_empty());
    words.collect::<Vec<_>>().join(" ")
}

/// Text for the query of a URL.
fn encoded(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' | b'-' | b'.' | b'_' | b'~' => encoded.push(char::from(byte)),
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}
