//! A day as it is stored and sent: the versioned JSON form and its validation. Nothing here is derived.

use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashSet;
use std::fmt;

/// The version this engine reads and writes.
pub const VERSION: u32 = 1;
/// The most minutes a rule may name, as in the Java scheduler's contract.
const MAX_RULE_MINUTES: i64 = 240;
/// Times lie within this many seconds of the origin (about ten years), so sums of them never leave an `i64`.
const MAX_SECONDS: i64 = 315_360_000;
/// The largest leg, in minutes and in meters: the contract's `Integer.MAX_VALUE` readings.
const MAX_LEG: u32 = i32::MAX as u32;

/// Why a day was refused. The message names the field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused(pub String);

impl fmt::Display for Refused {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "{}", self.0)
    }
}
impl std::error::Error for Refused {}

/// Reads a field that may be null but not absent: a day that leaves out its lunch rule is not a day without lunch.
fn given<'de, D: Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<Option<T>, D::Error> {
    Option::deserialize(input)
}

fn check(holds: bool, message: impl FnOnce() -> String) -> Result<(), Refused> {
    if holds { Ok(()) } else { Err(Refused(message())) }
}

/// One day of technicians, visits and the roads between them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Day {
    /// The format's version, [`VERSION`].
    pub version: u32,
    /// What the day is called in reports.
    pub name: String,
    /// The cost rates.
    pub rates: Rates,
    /// The late-arrival buffer; null when the client has none.
    #[serde(deserialize_with = "given")]
    pub arrival_buffer: Option<ArrivalBuffer>,
    /// The technicians, in the order the leg tables use.
    pub technicians: Vec<Technician>,
    /// The visits, in the order the leg tables use.
    pub visits: Vec<Visit>,
    /// The roads out: a row for each technician's start point, then one for each visit, with a column for each visit.
    pub onward: Vec<Vec<Option<Leg>>>,
    /// The roads back: a row for each visit, with a column for each technician's end point.
    pub homeward: Vec<Vec<Option<Leg>>>,
}

/// Cost rates in whole units of 1e-4 dollars.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rates {
    /// Per regular hour, at most 500 dollars.
    pub regular_hourly: i64,
    /// Per overtime hour, at most 500 dollars.
    pub overtime_hourly: i64,
    /// Per mile, at most 25 dollars.
    pub mileage_per_mile: i64,
}

/// The end of each window that planning avoids: a share of the window, held between two bounds and to half the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArrivalBuffer {
    /// Percent of the window, 0 to 50.
    pub percent: i64,
    /// The least minutes.
    pub min_minutes: i64,
    /// The most minutes; zero is no buffer.
    pub max_minutes: i64,
}

impl ArrivalBuffer {
    /// The minutes at the end of a window of this many whole minutes that planning avoids.
    #[must_use]
    pub fn minutes(self, window: i64) -> i64 {
        (window * self.percent / 100).max(self.min_minutes).min(self.max_minutes).min(window / 2)
    }
}

/// A half-open span of seconds after the origin, written `[start, end]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "(i64, i64)", into = "(i64, i64)")]
pub struct Span {
    /// The first second inside.
    pub start: i64,
    /// The first second after.
    pub end: i64,
}
impl From<(i64, i64)> for Span {
    fn from((start, end): (i64, i64)) -> Self {
        Self { start, end }
    }
}
impl From<Span> for (i64, i64) {
    fn from(span: Span) -> Self {
        (span.start, span.end)
    }
}

/// A road's buffered minutes and its meters, written `[minutes, meters]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "(u32, u32)", into = "(u32, u32)")]
pub struct Leg {
    /// Whole minutes with the travel buffer.
    pub minutes: u32,
    /// Road meters.
    pub meters: u32,
}
impl From<(u32, u32)> for Leg {
    fn from((minutes, meters): (u32, u32)) -> Self {
        Self { minutes, meters }
    }
}
impl From<Leg> for (u32, u32) {
    fn from(leg: Leg) -> Self {
        (leg.minutes, leg.meters)
    }
}

/// Which comes first where a lunch at a customer meets a drive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LunchOrder {
    /// Finish the job, eat at that customer, then drive on.
    LunchThenDrive,
    /// Drive to the next customer, eat on arrival, then do the job.
    DriveThenLunch,
}

/// An unpaid lunch that starts no earlier than the window's start and ends no later than its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Lunch {
    /// When the whole lunch must lie.
    pub window: Span,
    /// Its length.
    pub minutes: i64,
    /// Its side of the drive.
    pub order: LunchOrder,
}

/// A technician's day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Technician {
    /// The host's id.
    pub id: String,
    /// The regular shift.
    pub shift: Span,
    /// The most paid minutes.
    pub max_paid_minutes: i64,
    /// The most minutes past the shift's end.
    pub max_overtime_minutes: i64,
    /// The services this technician may do.
    pub services: Vec<String>,
    /// Approved time off.
    pub absences: Vec<Span>,
    /// The day's lunch; null when it has none.
    #[serde(deserialize_with = "given")]
    pub lunch: Option<Lunch>,
    /// The visits planned now, as positions in [`Day::visits`], in order.
    pub route: Vec<usize>,
    /// How many visits at the start of the route may not move.
    pub locked: usize,
    /// The regular minutes that fairness counts, when the shift, the time off and the lunch no longer tell: on a day in
    /// progress, those of the whole day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regular_minutes: Option<i64>,
    /// Not supported yet: what the vehicle can carry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capacity: Option<serde_json::Value>,
}

/// A customer visit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Visit {
    /// The host's id.
    pub id: String,
    /// The service it needs.
    pub service: String,
    /// The job's length.
    pub minutes: i64,
    /// When the technician must arrive: at or after the start and before the end.
    pub window: Span,
    /// Not supported yet: what an optional visit is worth.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prize: Option<serde_json::Value>,
    /// Not supported yet: the parts it takes from the vehicle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load: Option<serde_json::Value>,
    /// Not supported yet: the visits that must start together with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starts_with: Option<serde_json::Value>,
}

impl Day {
    /// Reads and validates a day.
    ///
    /// # Errors
    /// When the text is not a day of this version, breaks a rule of the contract or uses a field not supported yet.
    pub fn from_json(text: &str) -> Result<Self, Refused> {
        let day: Self = serde_json::from_str(text).map_err(|error| Refused(format!("not a day: {error}")))?;
        day.validate()?;
        Ok(day)
    }

    /// Checks everything the engine relies on.
    ///
    /// # Errors
    /// Names the first field that breaks the contract.
    pub fn validate(&self) -> Result<(), Refused> {
        check(self.version == VERSION, || format!("version must be {VERSION}, not {}", self.version))?;
        let Rates { regular_hourly, overtime_hourly, mileage_per_mile } = self.rates;
        for (name, value, cap) in [
            ("rates.regularHourly", regular_hourly, 5_000_000),
            ("rates.overtimeHourly", overtime_hourly, 5_000_000),
            ("rates.mileagePerMile", mileage_per_mile, 250_000),
        ] {
            check((0..=cap).contains(&value), || format!("{name} must be in [0, {cap}]"))?;
        }
        if let Some(buffer) = self.arrival_buffer {
            check((0..=50).contains(&buffer.percent), || "arrivalBuffer.percent must be in [0, 50]".into())?;
            let bounds = 0 <= buffer.min_minutes
                && buffer.min_minutes <= buffer.max_minutes
                && buffer.max_minutes <= MAX_RULE_MINUTES;
            check(bounds, || format!("arrivalBuffer must have 0 <= minMinutes <= maxMinutes <= {MAX_RULE_MINUTES}"))?;
        }
        check(!self.technicians.is_empty(), || "technicians must not be empty".into())?;
        check(self.technicians.len() <= 1000 && self.visits.len() <= 10_000, || "the day is too large".into())?;
        let mut names = HashSet::new();
        for visit in &self.visits {
            check(names.insert(visit.id.as_str()), || format!("visit {} is repeated", visit.id))?;
            visit.validate()?;
        }
        names.clear();
        let mut planned = vec![false; self.visits.len()];
        for technician in &self.technicians {
            check(names.insert(technician.id.as_str()), || format!("technician {} is repeated", technician.id))?;
            technician.validate()?;
            for &visit in &technician.route {
                let known = planned.get_mut(visit);
                let free = known.is_some_and(|taken| !std::mem::replace(taken, true));
                check(free, || format!("technician {}: route names visit {visit} twice or not at all", technician.id))?;
            }
        }
        let (technicians, visits) = (self.technicians.len(), self.visits.len());
        table("onward", &self.onward, technicians + visits, visits)?;
        table("homeward", &self.homeward, visits, technicians)
    }
}

fn table(name: &str, rows: &[Vec<Option<Leg>>], height: usize, width: usize) -> Result<(), Refused> {
    check(rows.len() == height && rows.iter().all(|row| row.len() == width), || {
        format!("{name} must have {height} rows of {width} legs")
    })?;
    let fits = rows.iter().flatten().flatten().all(|leg| leg.minutes <= MAX_LEG / 60 && leg.meters <= MAX_LEG);
    check(fits, || format!("{name} has a leg out of range"))
}

fn span(owner: &str, name: &str, span: Span) -> Result<(), Refused> {
    let near = span.start.abs() <= MAX_SECONDS && span.end.abs() <= MAX_SECONDS;
    check(near && span.start < span.end, || format!("{owner}: {name} must have start < end, near the origin"))
}

fn unsupported(owner: &str, name: &str, value: Option<&serde_json::Value>) -> Result<(), Refused> {
    check(value.is_none(), || format!("{owner}: {name} is not supported yet"))
}

impl Technician {
    fn validate(&self) -> Result<(), Refused> {
        let owner = format!("technician {}", self.id);
        span(&owner, "shift", self.shift)?;
        check(self.shift.end - self.shift.start <= 172_800, || format!("{owner}: shift must be at most two days"))?;
        for absence in &self.absences {
            span(&owner, "absences", *absence)?;
        }
        check((0..=1440).contains(&self.max_paid_minutes), || format!("{owner}: maxPaidMinutes must be in [0, 1440]"))?;
        check((0..=1440).contains(&self.max_overtime_minutes), || {
            format!("{owner}: maxOvertimeMinutes must be in [0, 1440]")
        })?;
        check(self.locked <= self.route.len(), || format!("{owner}: locked exceeds the route"))?;
        if let Some(lunch) = self.lunch {
            span(&owner, "lunch.window", lunch.window)?;
            check((1..=MAX_RULE_MINUTES).contains(&lunch.minutes), || {
                format!("{owner}: lunch.minutes must be in [1, {MAX_RULE_MINUTES}]")
            })?;
            check(lunch.window.start + lunch.minutes * 60 <= lunch.window.end, || {
                format!("{owner}: the lunch does not fit its window")
            })?;
            let shift = self.shift.start <= lunch.window.start && lunch.window.end <= self.shift.end;
            let clear = self.absences.iter().all(|off| off.end <= lunch.window.start || lunch.window.end <= off.start);
            check(shift && clear, || format!("{owner}: the lunch window must lie in the shift and clear of time off"))?;
        }
        check(self.regular_minutes.is_none_or(|minutes| (0..=2880).contains(&minutes)), || {
            format!("{owner}: regularMinutes must be in [0, 2880]")
        })?;
        unsupported(&owner, "capacity", self.capacity.as_ref())
    }
}

impl Visit {
    fn validate(&self) -> Result<(), Refused> {
        let owner = format!("visit {}", self.id);
        span(&owner, "window", self.window)?;
        check((1..=1440).contains(&self.minutes), || format!("{owner}: minutes must be in [1, 1440]"))?;
        unsupported(&owner, "prize", self.prize.as_ref())?;
        unsupported(&owner, "load", self.load.as_ref())?;
        unsupported(&owner, "startsWith", self.starts_with.as_ref())
    }
}
