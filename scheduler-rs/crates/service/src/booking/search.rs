//! A search for offers on the dates of its request. It asks nobody for anything: whoever uses it brings what is stored and
//! the roads, and stores what it leads to.

use super::HOLD;
use super::offers::{Offer, OfferSet, OffersRequest, Refinement, RefinementStop, StageTimings};
use super::reconcile::{Ending, HostDay, Reconciled, stale};
use super::state::{CoordinateSource, HoldState};
use crate::answer::{Problem, SkipReason, SkippedTechnicianDay};
use crate::calculate::{Failed, breaks};
use crate::draft::{Draft, Point, Road, Stop};
use crate::facts::{Address, TechnicianDay, Window};
use crate::roads::Found;
use crate::store::{Booked, DayKey, DayWrite, Drive, Publication, StoredDay};
use crate::time::{Date, Instant, Zone};
use engine::booking::{self, Reach};
use engine::daily::current;
use engine::problem::Problem as Tables;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::iter::once;
use std::mem::take;
use std::sync::Arc;
use uuid::Uuid;

/// The dates of a request, each with the routes that the scheduler plans with.
#[derive(Debug)]
pub(super) struct Dates {
    request: Arc<OffersRequest>,
    points: HashMap<Address, Point>,
    /// Where the job is.
    place: Point,
    now: Instant,
    days: Vec<Day>,
    /// Other dates with slots that were held for the job until now.
    elsewhere: Vec<(DayKey, DayWrite)>,
    /// All slots that are held for the job, wherever they are.
    held: HashSet<String>,
}

/// One date.
#[derive(Debug)]
struct Day {
    key: DayKey,
    stored: StoredDay,
    kept: Reconciled,
    /// The technician-days on which nothing can be offered.
    skipped: Vec<SkippedTechnicianDay>,
}

/// A search that has tried the job in every place of the days as they stand.
#[derive(Debug)]
pub(super) struct Search {
    all: Dates,
    roads: Found,
    /// The dates on which somebody works, as positions among all.
    numbers: Vec<usize>,
    /// These dates as the engine takes them.
    dates: Vec<booking::Date>,
    found: Vec<booking::Found>,
}

/// How a search went that has come to its end.
#[derive(Debug)]
pub(super) struct Passes {
    /// What became of the second pass.
    pub refinement: Refinement,
    /// What stopped it, if something did.
    pub stop: Option<RefinementStop>,
    /// The dates on which a pass did not finish that the offers depend on.
    pub incomplete: Vec<Date>,
    /// How many windows the first pass found.
    pub windows: i64,
    /// How long they took.
    pub timings: StageTimings,
}

impl Dates {
    /// Brings the facts of a request together with what is stored of its dates. Its addresses are at these points.
    ///
    /// # Errors
    /// With what the host is told whose facts contradict each other, or are from before others that were used already.
    pub fn new(
        request: Arc<OffersRequest>,
        points: HashMap<Address, Point>,
        booked: Booked,
        now: Instant,
    ) -> Result<Self, Problem> {
        let (metro, job) = (&request.snapshot.metro_id, &request.job.id);
        let (place, hosts) = request.facts(&points)?;
        let (mut others, mut days, mut changed) = (booked.days, Vec::new(), Vec::new());
        for host in &hosts {
            let key = DayKey { metro: metro.clone(), date: host.date() };
            let stored = others.remove(&key).unwrap_or_default();
            let routes = HostDay::from(host);
            changed.extend(stored.state.iter().flat_map(|state| routes.outdated(state, key.date, now)));
            let kept = routes.reconcile(stored.state.clone(), Some(job), now);
            days.push(Day { key, stored, kept, skipped: host.skipped().to_vec() });
        }
        if !changed.is_empty() {
            return Err(stale(changed));
        }
        let elsewhere = others.into_iter().filter_map(|(key, StoredDay { version, state })| {
            let Reconciled { state, ended } = Reconciled::new(state?, Some(job), now);
            (!ended.is_empty()).then_some((key, DayWrite { version, state, ended, placed: true }))
        });
        let (elsewhere, held) = (elsewhere.collect(), booked.held.into_values().flatten().collect());
        drop(hosts);
        Ok(Self { request, points, place, now, days, elsewhere, held })
    }

    /// Every drive of the days as they stand, with the job in any place, and with or without the held slots. When they do
    /// not hold, the host's own routes are what is left, so their drives are among them.
    pub fn drives(&self) -> HashSet<Drive> {
        let mut drives = HashSet::from([(self.place, self.place)]);
        for (day, host) in self.days.iter().zip(hosts(&self.request, &self.points)) {
            let state = &day.kept.state;
            let alone = state.clone().without(|visit| state.holds.contains_key(visit));
            for draft in [Some(host.clone()), state.arrange(&host), alone.arrange(&host)].iter().flatten() {
                drives.extend(draft.current_drives().chain(draft.drives_through(self.place)));
            }
        }
        drives
    }

    /// The first pass: tries the job in every place of the days as they stand. These are the roads for its drives.
    ///
    /// # Errors
    /// When the engine does not take a day, or is broken.
    pub fn stand(mut self, roads: Found) -> Result<Search, Failed> {
        let road = |from, to| roads.road(from, to);
        for (day, host) in self.days.iter_mut().zip(hosts(&self.request, &self.points)) {
            day.settle(&host, road)?;
        }
        let (numbers, dates) = self.engine(road)?;
        let found = booking::search(&dates, Reach::default().standing(), || false)?;
        Ok(Search { all: self, roads, numbers, dates, found })
    }

    /// The dates on which somebody works, as positions among all and as the engine takes them.
    fn engine(&self, road: impl Fn(Point, Point) -> Option<Road>) -> Result<(Vec<usize>, Vec<booking::Date>), Failed> {
        let days = self.days.iter().zip(hosts(&self.request, &self.points)).enumerate();
        let dates = days.filter_map(|(number, (day, host))| {
            let draft = day.arranged(&host);
            draft.and_then(|draft| self.date(day, &draft, &road)).transpose().map(|date| Ok((number, date?)))
        });
        dates.collect()
    }

    /// A date as the engine takes it, with the job once for each slot that may be held; `None` when nobody works on it.
    fn date(
        &self,
        day: &Day,
        draft: &Draft,
        road: impl Fn(Point, Point) -> Option<Road>,
    ) -> Result<Option<booking::Date>, Failed> {
        if draft.days().len() == 0 {
            return Ok(None);
        }
        let OffersRequest { job, offer_limit, window_hours, snapshot, .. } = &*self.request;
        let slots: Vec<String> = (0..*offer_limit).map(|_| Uuid::new_v4().to_string()).collect();
        let mut draft = draft.clone();
        let held = draft.stops().iter().enumerate().filter(|(_, stop)| day.kept.state.holds.contains_key(stop.id));
        let held = held.map(|(visit, _)| visit).collect();
        let paths = draft.routes().map(|(seat, stops)| {
            let points = once(seat.start).chain(stops.iter().map(|stop| stop.point)).chain([seat.end]);
            points.collect::<Vec<Point>>()
        });
        let detours = paths.map(|path| detour(&path, self.place, &road)).collect();
        // The engine puts the window of a slot where it finds it. Only its length matters here.
        let start = day.key.date.at(0);
        let window = Window { start, end: start.minutes_after(window_hours * 60) };
        let first = draft.stops().len();
        for id in &slots {
            draft.add(Stop { id, service: &job.service_id, minutes: job.duration_minutes, window, point: self.place });
        }
        let facts = draft.day(road);
        let tables = Tables::new(&facts).map_err(|refused| Failed::uncountable(&refused))?;
        let able =
            |technician: usize| tables.technicians[technician].capacity > 0 && tables.qualified(technician, first);
        let shifts = draft.days().enumerate().filter(|&(technician, _)| able(technician)).map(|(_, day)| day);
        let starts: BTreeSet<i64> = shifts
            .flat_map(|day| starts(day.service_date, day.shift, &snapshot.time_zone, *window_hours))
            .map(|start| draft.second(start))
            .collect();
        let starts = starts.into_iter().collect();
        Ok(Some(booking::Date { day: facts, copies: slots.len(), held, starts, detours }))
    }
}

impl Day {
    /// The host's day with the routes that the scheduler plans with, without the technicians who are left out.
    fn arranged<'a>(&'a self, host: &Draft<'a>) -> Result<Draft<'a>, Failed> {
        let draft = self.kept.state.arrange(host);
        let draft = draft.ok_or_else(|| Failed::Broken("a date has other visits than the host".into()))?;
        Ok(draft.only(|technician| self.skipped.iter().all(|skipped| skipped.technician_id != technician)))
    }

    /// Finds out which routes hold with the facts that the host has now. When one of the scheduler's own does not, all
    /// held slots are lost. A technician whose appointments do not even hold as the host has them is left out.
    fn settle(&mut self, host: &Draft, road: impl Fn(Point, Point) -> Option<Road>) -> Result<(), Failed> {
        loop {
            let draft = self.arranged(host)?;
            if draft.days().len() == 0 {
                return Ok(());
            }
            let day = draft.day(&road);
            let tables = Tables::new(&day).map_err(|refused| Failed::uncountable(&refused))?;
            let Err(broken) = current(&day, &tables) else { return Ok(()) };
            let broken: Vec<_> = draft.days().zip(&broken).filter(|(_, broken)| !broken.holds()).collect();
            let known = &self.kept.state.technicians;
            let own = |day: &TechnicianDay| known.get(&day.technician_id).is_some_and(|day| day.route == day.expected);
            if broken.iter().all(|(day, _)| own(day)) {
                let skipped = broken.into_iter().map(|(day, broken)| SkippedTechnicianDay {
                    technician_id: day.technician_id.clone(),
                    service_date: day.service_date,
                    reason: SkipReason::CurrentRouteInfeasible,
                    message: format!("This technician-day {}, so nothing is offered on it", breaks(day, broken)),
                });
                let skipped: Vec<_> = skipped.collect();
                self.skipped.extend(skipped);
                return Ok(());
            }
            self.kept = HostDay::from(host).without_holds(take(&mut self.kept));
        }
    }
}

impl Search {
    /// How many windows have a place for the job.
    pub fn windows(&self) -> usize {
        self.found.iter().flat_map(|found| &found.windows).filter(|places| !places.is_empty()).count()
    }

    /// The dates with windows for the job. A place in them may only be found after other visits are moved.
    pub fn open(&self) -> Vec<Date> {
        self.those(|(date, _)| !date.starts.is_empty())
    }

    /// The dates that the last pass did not finish.
    pub fn unfinished(&self) -> Vec<Date> {
        self.those(|(_, found)| !found.finished)
    }

    fn those(&self, wanted: impl Fn((&booking::Date, &booking::Found)) -> bool) -> Vec<Date> {
        let dates = self.numbers.iter().zip(self.dates.iter().zip(&self.found)).filter(|(_, date)| wanted(*date));
        dates.map(|(&number, _)| self.all.days[number].key.date).collect()
    }

    /// The identity of the map that the roads are from.
    pub fn map(&self) -> &str {
        &self.roads.map
    }

    /// The drives that the second pass needs besides: between all visits of the technicians near the job.
    ///
    /// # Errors
    /// When the scheduler is broken.
    pub fn drives(&self) -> Result<HashSet<Drive>, Failed> {
        let hosts: Vec<Draft> = hosts(&self.all.request, &self.all.points).collect();
        let mut drives = HashSet::new();
        for (&number, (date, found)) in self.numbers.iter().zip(self.dates.iter().zip(&self.found)) {
            let near = found.shortlist.iter().map(|&technician| date.day.technicians[technician].id.as_str());
            let near: HashSet<&str> = near.collect();
            let draft = self.all.days[number].arranged(&hosts[number])?;
            drives.extend(draft.only(|technician| near.contains(technician)).drives());
        }
        drives.retain(|drive| !self.roads.roads.contains_key(drive));
        Ok(drives)
    }

    /// The second pass: goes on with other arrangements of the visits near the job until it is told to stop. These are the
    /// roads for its drives.
    ///
    /// # Errors
    /// When the engine does not take a day, or is broken.
    pub fn improve(mut self, roads: Found, stop: impl Fn() -> bool) -> Result<Self, Failed> {
        self.roads.roads.extend(roads.roads);
        (self.numbers, self.dates) = self.all.engine(|from, to| self.roads.road(from, to))?;
        self.found = booking::search(&self.dates, Reach::default(), stop)?;
        Ok(self)
    }

    /// Holds the best slots that were found.
    ///
    /// # Errors
    /// When the scheduler is broken.
    pub fn offer(self, passes: Passes) -> Result<Publication, Failed> {
        let Self { all: Dates { request, place, now, mut days, elsewhere, held, .. }, numbers, dates, found, .. } =
            self;
        let OffersRequest { job, window_hours, snapshot, .. } = &*request;
        let set = format!("set-{}", Uuid::new_v4());
        let expires_at = now.whole_milliseconds().minutes_after(HOLD);
        let source =
            if job.location.degrees().is_some() { CoordinateSource::Host } else { CoordinateSource::Nominatim };
        let (lat, lng) = job.location.degrees().unwrap_or_else(|| place.degrees());

        // Every date has the job as often as there may be offers.
        let most = dates.iter().map(|date| date.copies).max().unwrap_or_default();
        let chosen = booking::offer(&dates, &found, most)?;
        let mut offers = Vec::new();
        for (&position, plan) in &chosen.days {
            let (Day { key, kept: Reconciled { state, .. }, .. }, facts) =
                (&mut days[numbers[position]], &dates[position].day);
            for (technician, route) in facts.technicians.iter().zip(&plan.routes) {
                let mut visits = Vec::new();
                for (&visit, &arrival) in route.trips.iter().flat_map(|trip| trip.visits.iter().zip(&trip.arrivals)) {
                    let id = &facts.visits[visit].id;
                    visits.push(id.clone());
                    if let Some(hold) = state.holds.get_mut(id) {
                        hold.technician_id.clone_from(&technician.id);
                    }
                    let own = chosen.offers.iter().find(|offer| (offer.date, offer.visit) == (position, visit));
                    let Some(start) = own.map(|offer| key.date.at(offer.start)) else { continue };
                    let window = Window { start, end: start.minutes_after(window_hours * 60) };
                    let offer = Offer { offer_id: Uuid::new_v4().to_string(), service_date: key.date, window };
                    let hold = HoldState {
                        job_id: job.id.clone(),
                        offer_id: offer.offer_id.clone(),
                        offer_set_id: set.clone(),
                        expires_at,
                        service_id: job.service_id.clone(),
                        window_start: window.start,
                        window_end: window.end,
                        duration_minutes: job.duration_minutes,
                        lat,
                        lng,
                        planned_start: key.date.at(arrival),
                        technician_id: technician.id.clone(),
                        source: Some(source),
                    };
                    state.holds.insert(id.clone(), hold);
                    offers.push(offer);
                }
                if let Some(known) = state.technicians.get_mut(&technician.id) {
                    known.route = visits;
                }
            }
            state.check().map_err(Failed::Broken)?;
        }
        offers.sort_by(|one, next| (one.window.start, &one.offer_id).cmp(&(next.window.start, &next.offer_id)));

        let (mut writes, mut skipped) = (elsewhere, Vec::new());
        for Day {
            key,
            stored: StoredDay { version, state: before },
            kept: Reconciled { state, ended },
            skipped: own,
        } in days
        {
            skipped.extend(own);
            let placed = ended.values().any(|ending| *ending == Ending::Superseded)
                || state.holds.values().any(|hold| hold.offer_set_id == set);
            if before.as_ref() != Some(&state) {
                writes.push((key, DayWrite { version, state, ended, placed }));
            }
        }
        let Passes { refinement, stop, incomplete, windows, timings } = passes;
        let set = OfferSet {
            offer_set_id: set,
            expires_at,
            offers,
            search_complete: incomplete.is_empty(),
            skipped_technician_days: skipped,
            refinement: Some(refinement),
            incomplete_dates: Some(incomplete),
            refinement_stop: stop,
            regular_windows_found: Some(windows),
            stage_timings: Some(timings),
        };
        Ok(Publication { metro: snapshot.metro_id.clone(), job: job.id.clone(), held, days: writes, set })
    }
}

/// What the host has on each date of a request, even if nobody works on it.
fn hosts<'a>(request: &'a OffersRequest, points: &'a HashMap<Address, Point>) -> impl Iterator<Item = Draft<'a>> {
    request.horizon.dates().map(|date| Draft::new(&request.snapshot, date, points))
}

/// The least road seconds that a job at this place adds to the way from the start of a route through its visits to its
/// end; `None` when no roads lead there and on.
fn detour(path: &[Point], place: Point, road: impl Fn(Point, Point) -> Option<Road>) -> Option<i64> {
    let seconds = |from, to| road(from, to).map(|road| road.seconds);
    let added = path.windows(2).filter_map(|gap| {
        // On a day without visits nobody drives.
        let replaced = if path.len() == 2 { 0 } else { seconds(gap[0], gap[1])? };
        Some(seconds(gap[0], place)? + seconds(place, gap[1])? - replaced)
    });
    added.min()
}

/// When the arrival windows of this many hours start that fit into a shift. They start when clocks in the metro show a
/// full hour, and end on the shift's own date.
fn starts(date: Date, shift: Window, zone: &Zone, hours: i64) -> impl Iterator<Item = Instant> {
    let midnight = date.next().and_then(|next| zone.hour(next, 0));
    let last = midnight.map_or(shift.end, |midnight| midnight.min(shift.end));
    let full = (0..24).filter_map(move |hour| zone.hour(date, hour));
    full.filter(move |start| *start >= shift.start && start.minutes_after(hours * 60) <= last)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::booking::state::DayState;
    use crate::json;
    use serde_json::{Value, json};

    /// A place on a line.
    fn at(east: i32) -> Point {
        Point::new(41.0, f64::from(east) / 1e5)
    }

    /// The places are a second apart, and there are no roads to or from those beyond 1,000.
    fn road(from: Point, to: Point) -> Option<Road> {
        let [from, to] = [from, to].map(|point| (point.degrees().1 * 1e5).round() as i64);
        (from.max(to) <= 1000).then_some(Road { seconds: (from - to).abs(), meters: 0 })
    }

    fn roads(drives: HashSet<Drive>) -> Found {
        Found {
            map: "a map".into(),
            roads: drives.into_iter().map(|(from, to)| ((from, to), road(from, to))).collect(),
        }
    }

    /// The windows of this many hours that start on 2026-10-12, a Monday, or on another date in this shift.
    fn windows(zone: &str, start: &str, end: &str, hours: i64) -> Vec<String> {
        let shift =
            Window { start: Instant::parse(start).expect("a moment"), end: Instant::parse(end).expect("a moment") };
        let date = Date::parse(&start[..10]).expect("a date");
        let zone = Zone::find(zone).expect("a zone");
        starts(date, shift, &zone, hours).map(|start| start.to_string()[11..16].to_owned()).collect()
    }

    #[test]
    fn windows_start_on_the_hour_and_end_with_the_shift_or_the_date() {
        let chicago = |start, end, hours| windows("America/Chicago", start, end, hours);
        let shift = |hours| chicago("2026-10-12T08:00:00-05:00", "2026-10-12T17:00:00-05:00", hours);
        assert_eq!(shift(8), ["13:00", "14:00"]);
        assert_eq!(shift(9), ["13:00"]);
        assert!(shift(10).is_empty());
        let odd = chicago("2026-10-12T08:00:01-05:00", "2026-10-12T12:59:59-05:00", 2);
        assert_eq!(odd, ["14:00", "15:00"], "from 9 to 11 and from 10 to 12");
        let night = chicago("2026-10-12T21:30:00-05:00", "2026-10-13T06:00:00-05:00", 1);
        assert_eq!(night, ["03:00", "04:00"], "from 22 to 23 and from 23 to midnight");
        let night = chicago("2026-10-12T21:30:00-05:00", "2026-10-13T06:00:00-05:00", 2);
        assert_eq!(night, ["03:00"], "from 22 to midnight");
        // Clocks there show a full hour when it is half past the hour elsewhere.
        let island = windows("America/St_Johns", "2026-10-12T08:00:00-02:30", "2026-10-12T11:00:00-02:30", 2);
        assert_eq!(island, ["10:30", "11:30"]);
        // The hour from 2 to 3 is skipped, so this one starts and ends an hour of the clock later.
        let spring = chicago("2026-03-08T01:00:00-06:00", "2026-03-08T04:00:00-05:00", 1);
        assert_eq!(spring, ["07:00", "08:00", "08:00"]);
    }

    #[test]
    fn a_detour_is_the_shortest_way_past_a_place() {
        let detour =
            |path: &[i32], place| detour(&path.iter().map(|&east| at(east)).collect::<Vec<_>>(), at(place), road);
        assert_eq!(detour(&[0, 100, 50, 0], 60), Some(0));
        assert_eq!(detour(&[0, 100, 50, 0], 110), Some(20));
        assert_eq!(detour(&[0, 0], 110), Some(220));
        assert_eq!(detour(&[0, 50], 25), Some(50), "nobody would drive without the job");
        assert_eq!(detour(&[0, 1001, 50, 0], 60), Some(20), "only the last drive can be replaced");
        assert_eq!(detour(&[0, 50, 0], 1001), None);
    }

    /// A job of this length at 200 that needs a skill, for Monday and Tuesday. Ann has the skill, a visit at 100 and maybe
    /// a slot for another job at 300. Bob has none of these and works longer, and Cy has the skill and Monday off. On
    /// Tuesday only Bob works.
    fn dates(minutes: i64, slot: bool) -> Dates {
        let place = |east: i32| json!({ "lat": 41.0, "lng": f64::from(east) / 1e5 });
        let day = |technician: &str, date: &str, hours: [&str; 2], absences: Value| {
            let [start, end] = hours.map(|hour| format!("{date}T{hour}:00:00-05:00"));
            json!({
                "technicianId": technician, "serviceDate": date, "lastModified": "2026-10-10T15:00:00Z",
                "shift": { "start": start, "end": end }, "absences": absences,
                "start": place(0), "end": place(0), "maxPaidMinutes": 900,
            })
        };
        let off = json!([{ "start": "2026-10-12T06:00:00-05:00", "end": "2026-10-12T20:00:00-05:00" }]);
        let request = json!({
            "requestId": "5f0f2a1e-3c1f-4b57-9d0a-0d9d1f1c2b3a",
            "job": { "id": "job", "serviceId": "skill", "durationMinutes": minutes, "location": place(200) },
            "horizon": { "firstDate": "2026-10-12", "lastDate": "2026-10-13" }, "offerLimit": 3, "windowHours": 5,
            "snapshot": {
                "metroId": "omaha", "timeZone": "America/Chicago",
                "rates": {
                    "regularHourly": "20", "overtimeHourly": "30", "mileagePerMile": "0.67", "travelBufferPct": "0.2",
                    "travelBufferMinutes": 2,
                },
                "policy": {
                    "fairnessBudget": "0.02", "dailySearch": "TABU", "costSearchSeconds": 10, "fairnessSearchSeconds": 5,
                    "bookingDeadlineMs": 5000, "regularWindowThreshold": 2,
                },
                "technicians": [
                    { "id": "ann", "qualifications": ["skill", "service"] }, { "id": "bob", "qualifications": ["service"] },
                    { "id": "cy", "qualifications": ["skill"] },
                ],
                "technicianDays": [
                    day("ann", "2026-10-12", ["08", "17"], json!([])), day("bob", "2026-10-12", ["06", "20"], json!([])),
                    day("cy", "2026-10-12", ["06", "20"], off), day("bob", "2026-10-13", ["06", "20"], json!([])),
                ],
                "appointments": [{
                    "id": "visit", "technicianId": "ann", "serviceDate": "2026-10-12", "serviceId": "service",
                    "durationMinutes": 30, "location": place(100), "sequence": 0, "plannedStart": "2026-10-12T09:00:00-05:00",
                    "window": { "start": "2026-10-12T08:00:00-05:00", "end": "2026-10-12T17:00:00-05:00" },
                }],
            },
        });
        let version = Instant::parse("2026-10-10T15:00:00Z").expect("a moment").nanoseconds().to_string();
        let known = |expected: &[&str], route: &[&str]| {
            let [expected, route] = [expected, route].map(|visits| json!(visits));
            format!(r#"{{"version":{version},"expected":{expected},"route":{route},"superseded":[],"unwritten":null}}"#)
        };
        let hold = json!({
            "jobId": "another", "offerId": "offer", "offerSetId": "set-1", "expiresAt": "2026-10-11T12:10:00Z",
            "serviceId": "service", "windowStart": "2026-10-12T14:00:00Z", "windowEnd": "2026-10-12T19:00:00Z",
            "durationMinutes": 60, "lat": 41.0, "lng": 0.003, "plannedStart": "2026-10-12T14:20:00Z",
            "technicianId": "ann", "source": "HOST",
        });
        let (holds, route) =
            if slot { (json!({ "slot": hold }), vec!["visit", "slot"]) } else { (json!({}), vec!["visit"]) };
        let state = format!(
            r#"{{"holds":{holds},"technicians":{{"ann":{},"bob":{},"cy":{}}}}}"#,
            known(&["visit"], &route),
            known(&[], &[]),
            known(&[], &[]),
        );
        let state = json::read(&state, DayState::read).unwrap_or_else(|_| panic!("{state}"));
        let monday = DayKey { metro: "omaha".into(), date: Date::parse("2026-10-12").expect("a date") };
        let days = HashMap::from([(monday, StoredDay { version: 1, state: Some(state) })]);
        let request = Arc::new(OffersRequest::read(&request.to_string()).unwrap_or_else(|why| panic!("{why:?}")));
        let now = Instant::parse("2026-10-11T12:00:00Z").expect("a moment");
        Dates::new(request, HashMap::new(), Booked { days, held: HashMap::new() }, now).expect("dates")
    }

    /// What the first pass makes of these dates with the roads that it asks for.
    fn first_pass(dates: Dates) -> Search {
        let drives = dates.drives();
        dates.stand(roads(drives)).expect("a search")
    }

    #[test]
    fn the_engine_gets_the_facts_of_every_date() {
        let search = first_pass(dates(60, true));
        let [monday, tuesday] = &search.dates[..] else { panic!("two dates") };
        let visits: Vec<&str> = monday.day.visits[..2].iter().map(|visit| visit.id.as_str()).collect();
        assert_eq!((visits, &monday.held, monday.copies), (vec!["visit", "slot"], &vec![1], 3));
        for copy in &monday.day.visits[2..] {
            assert_eq!((copy.window.end - copy.window.start, copy.minutes), (5 * 3600, 60));
        }
        // Ann works from 8 to 17, which is from 13:00 to 22:00 in UTC. Nobody else can do the job.
        assert_eq!(monday.starts, [13, 14, 15, 16, 17].map(|hour| hour * 3600));
        assert_eq!(monday.detours, [Some(0), Some(400), Some(400)], "Ann passes by anyway");
        assert!(tuesday.starts.is_empty());
        assert_eq!((search.windows(), search.open().len(), search.numbers.len()), (5, 1, 2));
    }

    #[test]
    fn asks_for_every_road_that_the_search_needs() {
        let dates = dates(60, true);
        let drives = dates.drives();
        // With the slot and without it, and to the job from everywhere.
        for (from, to) in
            [(100, 300), (300, 0), (100, 0), (0, 100), (200, 200), (100, 200), (200, 300), (0, 200), (200, 0)]
        {
            assert!(drives.contains(&(at(from), at(to))), "from {from} to {to}");
        }
        let search = dates.stand(roads(drives.clone())).expect("a search");
        let more = search.drives().expect("drives");
        assert!(more.contains(&(at(300), at(100))) && more.is_disjoint(&drives), "{more:?}");
    }

    #[test]
    fn says_which_dates_it_has_not_finished() {
        let more = |search: &Search| roads(search.drives().expect("drives"));
        let (stopped, finished) = (first_pass(dates(60, true)), first_pass(dates(60, true)));
        assert_eq!(stopped.unfinished(), [], "the first pass is always finished");
        let roads = more(&stopped);
        let stopped = stopped.improve(roads, || true).expect("a search");
        assert_eq!((stopped.unfinished(), stopped.windows()), (vec![Date::parse("2026-10-12").expect("a date")], 5));
        let roads = more(&finished);
        assert_eq!(finished.improve(roads, || false).expect("a search").unfinished(), []);
    }

    #[test]
    fn the_first_pass_moves_nobody() {
        // Ann has no time for the job beside her visit, but Bob could take that.
        let points = [0, 100, 200].map(at);
        let all = points.iter().flat_map(|from| points.map(|to| (*from, to))).collect();
        let search = dates(505, false).stand(roads(all)).expect("a search");
        assert_eq!((search.windows(), search.open().len()), (0, 1));
        let search = search.improve(roads(HashSet::new()), || false).expect("a search");
        assert_eq!(search.windows(), 1);
    }
}
