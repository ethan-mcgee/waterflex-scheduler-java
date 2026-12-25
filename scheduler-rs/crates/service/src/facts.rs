//! The facts that a host sends with every calculation, and the limits that the contract sets for them.

use crate::decimal::Decimal;
use crate::draft::{Point, Road};
use crate::json::{Invalid, Node, Object, named};
use crate::time::{Date, Instant, Zone};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

/// The most seconds that a client's cost and fairness searches may take together.
pub const MAX_SEARCH_SECONDS: i64 = 240;

/// A postal address.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    /// The house number and the street.
    pub line1: String,
    /// An apartment, a suite or the like.
    pub line2: Option<String>,
    /// The city.
    pub city: String,
    /// The state's two letters.
    pub state: String,
    /// The ZIP code.
    pub postal_code: String,
}

impl Address {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("address.", &["line1", "line2", "city", "state", "postalCode"])?;
        let address = Self {
            line1: object.words("line1")?,
            line2: object.optional("line2", Node::text)?,
            city: object.words("city")?,
            state: object.text("state")?,
            postal_code: object.words("postalCode")?,
        };
        if address.state.encode_utf16().count() != 2 {
            return Err(object.refuse("address.state must be two letters"));
        }
        if address.postal_code.encode_utf16().count() < 5 {
            return Err(object.refuse("address.postalCode is too short"));
        }
        Ok(address)
    }
}

/// A place, by its coordinates or by an address that the scheduler looks up. Coordinates count when both are there.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    /// Degrees north, with `lng` or not at all.
    pub lat: Option<f64>,
    /// Degrees east.
    pub lng: Option<f64>,
    /// The address, which may be missing when there are coordinates.
    pub address: Option<Address>,
}

impl Location {
    /// The address, when it is needed to find the place.
    #[must_use]
    pub fn unknown(&self) -> Option<&Address> {
        if self.degrees().is_some() { None } else { self.address.as_ref() }
    }

    /// The degrees north and east, when the host knows them.
    #[must_use]
    pub fn degrees(&self) -> Option<(f64, f64)> {
        self.lat.zip(self.lng)
    }

    /// Where the place is, by its degrees or else by its address, of which these are known.
    #[must_use]
    pub fn point(&self, known: &HashMap<Address, Point>) -> Option<Point> {
        let own = self.degrees().map(|(lat, lng)| Point::new(lat, lng));
        own.or_else(|| known.get(self.address.as_ref()?).copied())
    }

    pub(crate) fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["lat", "lng", "address"])?;
        let degrees = |name, most| match object.optional(name, Node::number)? {
            Some(degrees) if !(-most..=most).contains(&degrees) => Err(object.refuse(format_args!("Invalid {name}"))),
            degrees => Ok(degrees),
        };
        let (lat, lng) = (degrees("lat", 90.0)?, degrees("lng", 180.0)?);
        let address = object.optional("address", Address::read)?;
        if lat.is_some() != lng.is_some() {
            return Err(object.refuse("lat and lng must be given together"));
        }
        if lat.is_none() && address.is_none() {
            return Err(object.refuse("Location needs coordinates or an address"));
        }
        Ok(Self { lat, lng, address })
    }
}

/// A stretch of time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    /// The first moment inside.
    pub start: Instant,
    /// The first moment after.
    pub end: Instant,
}

impl Window {
    pub(crate) fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("window.", &["start", "end"])?;
        let window =
            Self { start: object.required("start", Node::instant)?, end: object.required("end", Node::instant)? };
        if window.start >= window.end {
            return Err(object.refuse("window.start must be before window.end"));
        }
        Ok(window)
    }
}

/// What the client pays, and how much longer than the map says a drive is planned.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rates {
    /// Dollars for a regular hour, at most 500 and with at most four decimal places.
    pub regular_hourly: Decimal,
    /// Dollars for an overtime hour, with the same limits.
    pub overtime_hourly: Decimal,
    /// Dollars for a mile, at most 25 and with at most four decimal places.
    pub mileage_per_mile: Decimal,
    /// The share by which a drive is planned longer.
    pub travel_buffer_pct: Decimal,
    /// The minutes that every drive is planned longer besides.
    pub travel_buffer_minutes: i64,
    /// The end of each arrival window that planning avoids; `None` when the client has no such buffer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrival_buffer: Option<ArrivalBuffer>,
}

impl Rates {
    /// The minutes that are planned for a drive on this road.
    #[must_use]
    pub fn drive_minutes(&self, road: Road) -> i64 {
        self.travel_buffer_pct.longer_minutes(road.seconds).saturating_add(self.travel_buffer_minutes)
    }

    fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["regularHourly", "overtimeHourly", "mileagePerMile", "travelBufferPct", "travelBufferMinutes"];
        let object = node.object("", &[&known[..], &["arrivalBuffer"]].concat())?;
        let rate = |name, most: i64| {
            let rate = object.decimal(name)?;
            if rate.ten_thousandths().is_none_or(|units| units > most * 10_000) {
                let limits = format_args!("{name} must have at most 4 decimal places and be at most {most}");
                return Err(object.refuse(limits));
            }
            Ok(rate)
        };
        Ok(Self {
            regular_hourly: rate("regularHourly", 500)?,
            overtime_hourly: rate("overtimeHourly", 500)?,
            mileage_per_mile: rate("mileagePerMile", 25)?,
            travel_buffer_pct: object.decimal("travelBufferPct")?,
            travel_buffer_minutes: object.whole("travelBufferMinutes", 0..=120)?,
            arrival_buffer: object.optional("arrivalBuffer", ArrivalBuffer::read)?,
        })
    }
}

/// The late-arrival buffer: a share of each window, held between two bounds and never more than half of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArrivalBuffer {
    /// Percent of the window, at most 50.
    pub percent: i64,
    /// The fewest minutes.
    pub min_minutes: i64,
    /// The most minutes, at most 240. With 0 there is no buffer.
    pub max_minutes: i64,
}

impl ArrivalBuffer {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("rates.arrivalBuffer.", &["percent", "minMinutes", "maxMinutes"])?;
        let buffer = Self {
            percent: object.whole("percent", 0..=50)?,
            min_minutes: object.whole("minMinutes", 0..=240)?,
            max_minutes: object.whole("maxMinutes", 0..=240)?,
        };
        if buffer.min_minutes > buffer.max_minutes {
            let order = "rates.arrivalBuffer.minMinutes must be at most rates.arrivalBuffer.maxMinutes";
            return Err(object.refuse(order));
        }
        Ok(buffer)
    }
}

named! {
    /// The searches of the Java scheduler. This one has a single search of its own, on which the choice has no effect.
    pub enum DailySearch {
        /// Moves and swaps of single visits.
        Tabu = "TABU",
        /// The same with runs of visits.
        TabuKopt = "TABU_KOPT",
        /// The same with a shorter memory.
        TabuKoptSize3 = "TABU_KOPT_SIZE_3",
    }
}

/// The client's own choices for its calculations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Policy {
    /// The share that a fairer plan may cost more than the cheapest one, at most 1.
    pub fairness_budget: Decimal,
    /// The daily search.
    pub daily_search: DailySearch,
    /// Seconds to look for the cheapest plan.
    pub cost_search_seconds: i64,
    /// Seconds to look for the fairest plan within the budget; 0 leaves that out.
    pub fairness_search_seconds: i64,
    /// Milliseconds that a booking search may take.
    pub booking_deadline_ms: i64,
    /// The number of regular windows above which a booking search is refined only briefly.
    pub regular_window_threshold: i64,
    /// Milliseconds for that brief refinement; `None` leaves them to the scheduler.
    pub booking_refinement_ms: Option<i64>,
    /// Seconds without a better plan after which a search ends; `None` when only its time ends it.
    pub unimproved_search_seconds: Option<i64>,
}

impl Policy {
    /// How long a search for a proposal may take.
    #[must_use]
    pub fn search_time(&self) -> Duration {
        Duration::from_secs((self.cost_search_seconds + self.fairness_search_seconds).unsigned_abs())
    }

    /// How long a call about a booking may take.
    #[must_use]
    pub fn booking_time(&self) -> Duration {
        Duration::from_millis(self.booking_deadline_ms.unsigned_abs())
    }

    /// How long a search for offers may be refined that could do without; `None` leaves it to the scheduler.
    #[must_use]
    pub fn refinement_time(&self) -> Option<Duration> {
        self.booking_refinement_ms.map(|time| Duration::from_millis(time.unsigned_abs()))
    }

    fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["fairnessBudget", "dailySearch", "costSearchSeconds", "fairnessSearchSeconds"];
        let rest = ["bookingDeadlineMs", "regularWindowThreshold", "bookingRefinementMs", "unimprovedSearchSeconds"];
        let object = node.object("policy.", &[known, rest].concat())?;
        let fairness_budget = object.decimal("fairnessBudget")?;
        if fairness_budget.exceeds(1) {
            return Err(object.refuse("policy.fairnessBudget must be at most 1"));
        }
        let cost_search_seconds = object.whole("costSearchSeconds", 5..=MAX_SEARCH_SECONDS)?;
        let fairness_search_seconds = object.whole("fairnessSearchSeconds", 0..=MAX_SEARCH_SECONDS)?;
        if cost_search_seconds + fairness_search_seconds > MAX_SEARCH_SECONDS {
            return Err(object.refuse(format_args!(
                "policy.costSearchSeconds and policy.fairnessSearchSeconds together must be at most {MAX_SEARCH_SECONDS}"
            )));
        }
        Ok(Self {
            fairness_budget,
            daily_search: object.required("dailySearch", DailySearch::read)?,
            cost_search_seconds,
            fairness_search_seconds,
            booking_deadline_ms: object.whole("bookingDeadlineMs", 1000..=5000)?,
            regular_window_threshold: object.whole("regularWindowThreshold", 0..=1000)?,
            booking_refinement_ms: object.optional_whole("bookingRefinementMs", 0..=3000)?,
            unimproved_search_seconds: object.optional_whole("unimprovedSearchSeconds", 1..=cost_search_seconds)?,
        })
    }
}

/// A technician and the services they may do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Technician {
    /// The host's ID.
    pub id: String,
    /// The IDs of the services.
    pub qualifications: Vec<String>,
}

impl Technician {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("technician.", &["id", "qualifications"])?;
        Ok(Self { id: object.id("id")?, qualifications: object.ids("qualifications")? })
    }
}

/// A technician's work on one date.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TechnicianDay {
    /// The technician.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// When the host last changed the day. A proposal can only be committed to the same version.
    pub last_modified: Instant,
    /// The regular shift.
    pub shift: Window,
    /// Approved time off.
    pub absences: Vec<Window>,
    /// Where the technician leaves from.
    pub start: Location,
    /// Where the technician comes back to.
    pub end: Location,
    /// The most minutes that may be paid.
    pub max_paid_minutes: i64,
    /// The unpaid lunch; `None` when the day has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lunch: Option<Lunch>,
}

impl TechnicianDay {
    fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["technicianId", "serviceDate", "lastModified", "shift", "absences"];
        let object =
            node.object("technicianDay.", &[&known[..], &["start", "end", "maxPaidMinutes", "lunch"]].concat())?;
        let day = Self {
            technician_id: object.id("technicianId")?,
            service_date: object.required("serviceDate", Node::date)?,
            last_modified: object.required("lastModified", Node::instant)?,
            shift: object.required("shift", Window::read)?,
            absences: object.list("absences", Window::read)?,
            start: object.required("start", Location::read)?,
            end: object.required("end", Location::read)?,
            max_paid_minutes: object.whole("maxPaidMinutes", 1..=1440)?,
            lunch: object.optional("lunch", Lunch::read)?,
        };
        if let Some(lunch) = day.lunch {
            if lunch.earliest_start < day.shift.start || lunch.latest_end > day.shift.end {
                return Err(object.refuse("technicianDay.lunch must lie inside technicianDay.shift"));
            }
            if day.absences.iter().any(|off| off.start < lunch.latest_end && lunch.earliest_start < off.end) {
                return Err(object.refuse("technicianDay.lunch must not overlap technicianDay.absences"));
            }
        }
        Ok(day)
    }
}

/// Which version of a technician-day somebody has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TechnicianDayVersion {
    /// The technician.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// When the host had last changed the day.
    pub last_modified: Instant,
}

impl TechnicianDayVersion {
    pub(crate) fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("technicianDay.", &["technicianId", "serviceDate", "lastModified"])?;
        Ok(Self {
            technician_id: object.id("technicianId")?,
            service_date: object.required("serviceDate", Node::date)?,
            last_modified: object.required("lastModified", Node::instant)?,
        })
    }
}

named! {
    /// What comes first where a lunch at a customer meets a drive.
    pub enum LunchOrder {
        /// Do the job, eat there, then drive on.
        LunchThenDrive = "LUNCH_THEN_DRIVE",
        /// Drive to the customer, eat there, then do the job.
        DriveThenLunch = "DRIVE_THEN_LUNCH",
    }
}

/// An unpaid lunch, for which the scheduler finds the time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lunch {
    /// When it may start at the earliest.
    pub earliest_start: Instant,
    /// When it has to be over.
    pub latest_end: Instant,
    /// How long it is.
    pub duration_minutes: i64,
    /// Its side of the drive.
    pub order: LunchOrder,
}

impl Lunch {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object =
            node.object("technicianDay.lunch.", &["earliestStart", "latestEnd", "durationMinutes", "order"])?;
        let lunch = Self {
            earliest_start: object.required("earliestStart", Node::instant)?,
            latest_end: object.required("latestEnd", Node::instant)?,
            duration_minutes: object.whole("durationMinutes", 1..=240)?,
            order: object.required("order", LunchOrder::read)?,
        };
        if lunch.earliest_start >= lunch.latest_end {
            let order = "technicianDay.lunch.earliestStart must be before technicianDay.lunch.latestEnd";
            return Err(object.refuse(order));
        }
        if lunch.latest_end.minutes_since(lunch.earliest_start) < lunch.duration_minutes {
            let room = "technicianDay.lunch.durationMinutes must fit between earliestStart and latestEnd";
            return Err(object.refuse(room));
        }
        Ok(lunch)
    }
}

/// A visit to a customer, where it is planned now.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Appointment {
    /// The host's ID.
    pub id: String,
    /// The technician who has it now.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// The service it needs.
    pub service_id: String,
    /// How long the job takes.
    pub duration_minutes: i64,
    /// When the technician has to arrive.
    pub window: Window,
    /// Where.
    pub location: Location,
    /// Its place in the technician's order now.
    pub sequence: i64,
    /// When it is planned to start now.
    pub planned_start: Instant,
}

impl Appointment {
    fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["id", "technicianId", "serviceDate", "serviceId", "durationMinutes"];
        let object =
            node.object("appointment.", &[&known[..], &["window", "location", "sequence", "plannedStart"]].concat())?;
        Ok(Self {
            id: object.id("id")?,
            technician_id: object.id("technicianId")?,
            service_date: object.required("serviceDate", Node::date)?,
            service_id: object.id("serviceId")?,
            duration_minutes: object.whole("durationMinutes", 1..=720)?,
            window: object.required("window", Window::read)?,
            location: object.required("location", Location::read)?,
            sequence: object.whole("sequence", 0..=i32::MAX.into())?,
            planned_start: object.required("plannedStart", Node::instant)?,
        })
    }
}

/// A job that is looking for a place.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    /// The host's ID.
    pub id: String,
    /// The service it needs.
    pub service_id: String,
    /// How long it takes.
    pub duration_minutes: i64,
    /// Where.
    pub location: Location,
}

impl Job {
    /// The names of its fields.
    pub(crate) const FIELDS: [&str; 4] = ["id", "serviceId", "durationMinutes", "location"];

    /// Takes the fields from an object, which may have others as well.
    pub(crate) fn of(object: &Object) -> Result<Self, Invalid> {
        Ok(Self {
            id: object.id("id")?,
            service_id: object.id("serviceId")?,
            duration_minutes: object.whole("durationMinutes", 1..=720)?,
            location: object.required("location", Location::read)?,
        })
    }
}

/// Everything a calculation needs to know. No fact appears twice or refers to one that is missing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// The metro whose roads are used.
    pub metro_id: String,
    /// The metro's time zone.
    pub time_zone: Zone,
    /// What the client pays.
    pub rates: Rates,
    /// What the client chose.
    pub policy: Policy,
    /// The technicians.
    pub technicians: Vec<Technician>,
    /// Their days.
    pub technician_days: Vec<TechnicianDay>,
    /// The visits on those days.
    pub appointments: Vec<Appointment>,
}

impl Snapshot {
    pub(crate) fn read(node: Node) -> Result<Self, Invalid> {
        let known = ["metroId", "timeZone", "rates", "policy", "technicians", "technicianDays", "appointments"];
        let object = node.object("snapshot.", &known)?;
        let zone = object.optional("timeZone", Node::text)?.ok_or_else(|| object.refuse("Missing timeZone"))?;
        let snapshot = Self {
            metro_id: object.id("metroId")?,
            time_zone: Zone::find(&zone).ok_or_else(|| object.refuse("Unknown timeZone"))?,
            rates: object.required("rates", Rates::read)?,
            policy: object.required("policy", Policy::read)?,
            technicians: object.list("technicians", Technician::read)?,
            technician_days: object.list("technicianDays", TechnicianDay::read)?,
            appointments: object.list("appointments", Appointment::read)?,
        };
        snapshot.check().map_err(|what| object.refuse(what))?;
        Ok(snapshot)
    }

    /// The addresses of the places without coordinates.
    pub fn addresses(&self) -> impl Iterator<Item = &Address> {
        let ends = self.technician_days.iter().flat_map(|day| [&day.start, &day.end]);
        ends.chain(self.appointments.iter().map(|visit| &visit.location)).filter_map(Location::unknown)
    }

    /// Checks that nothing has the ID of this job yet.
    pub(crate) fn lacks(&self, job: &str) -> Result<(), String> {
        if self.technician_days.iter().any(|day| day.technician_id == job) {
            Err(format!("job.id {job} is also a technician ID"))
        } else if self.appointments.iter().any(|visit| visit.id == job) {
            Err(format!("job.id {job} is already an appointment in the snapshot"))
        } else {
            Ok(())
        }
    }

    /// Checks that no technician-day is on another date. The appointments are then on this one as well.
    pub(crate) fn only_on(&self, date: Date) -> Result<(), String> {
        match self.technician_days.iter().find(|day| day.service_date != date) {
            None => Ok(()),
            Some(TechnicianDay { technician_id: technician, service_date: date, .. }) => {
                Err(format!("Technician-day {technician} on {date} is outside serviceDate"))
            }
        }
    }

    fn check(&self) -> Result<(), String> {
        let mut technicians = HashSet::new();
        for Technician { id, .. } in &self.technicians {
            if !technicians.insert(id) {
                return Err(format!("Duplicate technician {id}"));
            }
        }
        let mut days = HashSet::new();
        for TechnicianDay { technician_id: technician, service_date: date, .. } in &self.technician_days {
            if !technicians.contains(technician) {
                return Err(format!("Technician-day for unknown technician {technician}"));
            }
            if !days.insert((technician, date)) {
                return Err(format!("Duplicate technician-day {technician} on {date}"));
            }
        }
        let (mut appointments, mut sequences) = (HashSet::new(), HashSet::new());
        for Appointment { id, technician_id: technician, service_date: date, sequence, .. } in &self.appointments {
            if !appointments.insert(id) {
                return Err(format!("Duplicate appointment {id}"));
            }
            if !days.contains(&(technician, date)) {
                return Err(format!("Appointment {id} has no technician-day"));
            }
            if !sequences.insert((technician, date, sequence)) {
                return Err(format!("Duplicate sequence on {technician} on {date}"));
            }
        }
        Ok(())
    }
}
