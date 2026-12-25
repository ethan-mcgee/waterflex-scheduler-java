//! Instants, calendar dates and time zones, in the forms of the contract.

use jiff::tz::TimeZone;
use jiff::{SignedDuration, Timestamp, civil};
use serde::{Serialize, Serializer};
use std::fmt;

/// A calendar date, written `2026-10-12`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Date(civil::Date);

impl Date {
    /// Reads a date, or `None` when the text is no date of the form `YYYY-MM-DD`.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let [year, month, day] = numbers(text, b"dddd-dd-dd")?;
        civil::Date::new(i16::try_from(year).ok()?, i8::try_from(month).ok()?, i8::try_from(day).ok()?).ok().map(Self)
    }

    /// The seconds from the beginning of 1970 to that of this date, both in UTC.
    #[must_use]
    pub fn second(self) -> i64 {
        self.0.duration_since(civil::date(1970, 1, 1)).as_secs()
    }

    /// The date after this one. `None` at the end of the year 9999.
    #[must_use]
    pub fn next(self) -> Option<Self> {
        self.0.tomorrow().ok().map(Self)
    }

    /// The moment this many seconds after the date begins in UTC.
    ///
    /// # Panics
    /// When that is outside the years -9999 to 9999.
    #[must_use]
    pub fn at(self, second: i64) -> Instant {
        Instant::at(self.second() + second)
    }
}

impl fmt::Display for Date {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        write!(formatter, "{:04}-{:02}-{:02}", self.0.year(), self.0.month(), self.0.day())
    }
}

impl Serialize for Date {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

/// A moment, written `2026-10-12T13:24:00Z`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Instant(Timestamp);

impl Instant {
    /// The moment this many seconds after the beginning of 1970, in UTC.
    ///
    /// # Panics
    /// When that is outside the years -9999 to 9999, which no date of the contract is.
    #[must_use]
    pub fn at(second: i64) -> Self {
        Self(Timestamp::from_second(second).expect("a year of four digits"))
    }

    /// Now.
    #[must_use]
    pub fn now() -> Self {
        Self(Timestamp::now())
    }

    /// Reads an instant of RFC 3339, or `None` when the text is none.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let (front, rest) = text.split_at_checked(19)?;
        let [year, month, day, hour, minute, second] = numbers(front, b"dddd-dd-ddTdd:dd:dd")?;
        let (fraction, offset) = match rest.strip_prefix('.') {
            None => ("", rest),
            Some(rest) => rest.split_at(rest.bytes().take_while(u8::is_ascii_digit).count()),
        };
        if fraction.len() > 9 || (rest.starts_with('.') && fraction.is_empty()) {
            return None;
        }
        let nanos: i32 = format!("{fraction:0<9}").parse().ok()?;
        let offset = if offset.eq_ignore_ascii_case("z") {
            0
        } else {
            let behind = offset.strip_prefix('-');
            let [hours, minutes] = numbers(behind.or_else(|| offset.strip_prefix('+'))?, b"dd:dd")?;
            if minutes > 59 || hours * 60 + minutes > 18 * 60 {
                return None;
            }
            i64::from(hours * 60 + minutes) * if behind.is_some() { -60 } else { 60 }
        };
        let small = |number: i32| i8::try_from(number).ok();
        let year = i16::try_from(year).ok()?;
        let local =
            civil::DateTime::new(year, small(month)?, small(day)?, small(hour)?, small(minute)?, small(second)?, nanos);
        let local = local.ok()?.to_zoned(TimeZone::UTC).ok()?.timestamp();
        Timestamp::new(local.as_second().checked_sub(offset)?, local.subsec_nanosecond()).ok().map(Self)
    }

    /// The moment this many nanoseconds after the beginning of 1970, in UTC.
    #[must_use]
    pub fn from_nanoseconds(nanoseconds: i64) -> Self {
        Self(Timestamp::UNIX_EPOCH + SignedDuration::from_nanos(nanoseconds))
    }

    /// The nanoseconds since the beginning of 1970, in UTC.
    #[must_use]
    pub fn nanoseconds(self) -> i128 {
        self.0.as_nanosecond()
    }

    /// The same moment without what is shorter than a millisecond.
    #[must_use]
    pub fn whole_milliseconds(self) -> Self {
        let rest = self.0.subsec_nanosecond().rem_euclid(1_000_000);
        Self(self.0 - SignedDuration::from_nanos(rest.into()))
    }

    /// The moment to the millisecond, as the log writes it.
    #[must_use]
    pub fn milliseconds(self) -> String {
        format!("{:.3}", self.0)
    }

    /// The seconds since the beginning of 1970, in UTC, rounded down.
    #[must_use]
    pub fn floor(self) -> i64 {
        self.0.as_second() - i64::from(self.0.subsec_nanosecond() < 0)
    }

    /// The seconds since the beginning of 1970, in UTC, rounded up.
    #[must_use]
    pub fn ceil(self) -> i64 {
        self.0.as_second() + i64::from(self.0.subsec_nanosecond() > 0)
    }

    /// The whole minutes since an earlier moment, rounded down.
    #[must_use]
    pub fn minutes_since(self, earlier: Self) -> i64 {
        self.0.duration_since(earlier.0).as_mins()
    }

    /// The moment this many minutes later.
    ///
    /// # Panics
    /// When that is outside the years -9999 to 9999.
    #[must_use]
    pub fn minutes_after(self, minutes: i64) -> Self {
        Self(self.0.checked_add(SignedDuration::from_mins(minutes)).expect("a year of four digits"))
    }
}

impl From<Timestamp> for Instant {
    fn from(moment: Timestamp) -> Self {
        Self(moment)
    }
}

impl fmt::Display for Instant {
    /// As Java writes it: a fraction has 3, 6 or 9 digits, and none when it is 0.
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        let local = TimeZone::UTC.to_datetime(self.0);
        let (date, time) = (Date(local.date()), local.time());
        write!(formatter, "{date}T{:02}:{:02}:{:02}", time.hour(), time.minute(), time.second())?;
        match time.subsec_nanosecond() {
            0 => {}
            nanos if nanos % 1_000_000 == 0 => write!(formatter, ".{:03}", nanos / 1_000_000)?,
            nanos if nanos % 1_000 == 0 => write!(formatter, ".{:06}", nanos / 1_000)?,
            nanos => write!(formatter, ".{nanos:09}")?,
        }
        formatter.write_str("Z")
    }
}

impl Serialize for Instant {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

/// A time zone by its name, such as `America/Chicago`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Zone {
    name: String,
    rules: TimeZone,
}

impl Zone {
    /// The zone of this name, which has to be written as the time zone database writes it.
    #[must_use]
    pub fn find(name: &str) -> Option<Self> {
        let rules = TimeZone::get(name).ok().filter(|zone| zone.iana_name() == Some(name))?;
        Some(Self { name: name.into(), rules })
    }

    /// Its name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// The moment when clocks in this zone show this full hour of the date, or would if they did not skip it. `None` at the
    /// end of the year 9999.
    #[must_use]
    pub fn hour(&self, date: Date, hour: i8) -> Option<Instant> {
        self.moment(date.0, hour, 0)
    }

    /// When clocks in this zone last showed a full hour, which can be this very moment.
    #[must_use]
    pub fn full_hour(&self, moment: Instant) -> Instant {
        let clock = self.rules.to_datetime(moment.0).time();
        let seconds = i64::from(clock.minute()) * 60 + i64::from(clock.second());
        Instant(moment.0 - SignedDuration::new(seconds, clock.subsec_nanosecond()))
    }

    /// The next moment after this one when clocks in this zone show this time. `None` at the end of the year 9999.
    #[must_use]
    pub fn next(&self, after: Instant, hour: i8, minute: i8) -> Option<Instant> {
        let today = self.rules.to_datetime(after.0).date();
        let days = [today, today.tomorrow().ok()?];
        days.into_iter().filter_map(|date| self.moment(date, hour, minute)).find(|moment| *moment > after)
    }

    fn moment(&self, date: civil::Date, hour: i8, minute: i8) -> Option<Instant> {
        date.at(hour, minute, 0, 0).to_zoned(self.rules.clone()).ok().map(|moment| Instant(moment.timestamp()))
    }
}

impl Serialize for Zone {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.name)
    }
}

/// The numbers of a text of this form, where `d` is a digit, `T` a T in either case and all else itself.
fn numbers<const COUNT: usize>(text: &str, form: &[u8]) -> Option<[i32; COUNT]> {
    if text.len() != form.len() {
        return None;
    }
    let (mut numbers, mut index, mut inside) = ([0; COUNT], 0, false);
    for (byte, form) in text.bytes().zip(form) {
        match form {
            b'd' if byte.is_ascii_digit() => {
                numbers[index] = numbers[index] * 10 + i32::from(byte - b'0');
                inside = true;
            }
            b'd' => return None,
            b'T' if byte.eq_ignore_ascii_case(&b'T') => {}
            _ if byte == *form => {}
            _ => return None,
        }
        if *form != b'd' && inside {
            (index, inside) = (index + 1, false);
        }
    }
    Some(numbers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_writes_dates() {
        for text in ["2026-10-12", "2028-02-29", "0001-01-01", "9999-12-31"] {
            assert_eq!(Date::parse(text).expect("a date").to_string(), text);
        }
        assert_eq!(Date::parse("1970-01-03").expect("a date").second(), 2 * 86_400);
        assert_eq!(Date::parse("1969-12-31").expect("a date").second(), -86_400);
        for (date, next) in
            [("2026-12-31", Some("2027-01-01")), ("2028-02-28", Some("2028-02-29")), ("9999-12-31", None)]
        {
            assert_eq!(Date::parse(date).expect("a date").next(), next.and_then(Date::parse), "after {date}");
        }
        for text in ["2026-02-29", "2026-13-01", "2026-1-01", "26-10-12", "2026-10-12T00:00:00Z", "2026/10/12", ""] {
            assert_eq!(Date::parse(text), None, "{text}");
        }
    }

    #[test]
    fn reads_and_writes_instants() {
        for (text, written) in [
            ("2026-10-12T13:24:00Z", "2026-10-12T13:24:00Z"),
            ("2026-10-12t13:24:00z", "2026-10-12T13:24:00Z"),
            ("2026-10-12T08:24:00-05:00", "2026-10-12T13:24:00Z"),
            ("2026-10-12T23:24:00.5+10:30", "2026-10-12T12:54:00.500Z"),
            ("2026-10-12T13:24:00.120000Z", "2026-10-12T13:24:00.120Z"),
            ("2026-10-12T13:24:00.123456Z", "2026-10-12T13:24:00.123456Z"),
            ("2026-10-12T13:24:00.000000001Z", "2026-10-12T13:24:00.000000001Z"),
            ("1969-12-31T23:59:59.250Z", "1969-12-31T23:59:59.250Z"),
        ] {
            assert_eq!(Instant::parse(text).expect("an instant").to_string(), written, "{text}");
        }
        for text in [
            "2026-10-12T13:24:00",
            "2026-10-12T13:24Z",
            "2026-10-12 13:24:00Z",
            "2026-10-12T13:24:00.Z",
            "2026-10-12T13:24:00.1234567890Z",
            "2026-10-12T24:00:00Z",
            "2026-10-12T13:60:00Z",
            "2026-02-30T13:24:00Z",
            "2026-10-12T13:24:00+0500",
            "2026-10-12T13:24:00+19:00",
            "2026-10-12T13:24:00Zé",
            "2026-10-12T13:24:0é",
            "1760275440",
        ] {
            assert_eq!(Instant::parse(text), None, "{text}");
        }
    }

    #[test]
    fn counts_seconds_and_minutes() {
        let instant = |text| Instant::parse(text).expect("an instant");
        for (text, floor, ceil) in [
            ("1970-01-02T00:00:00Z", 86_400, 86_400),
            ("1970-01-01T00:00:00.999Z", 0, 1),
            ("1969-12-31T23:59:59.250Z", -1, 0),
            ("1969-12-31T23:59:58Z", -2, -2),
        ] {
            assert_eq!((instant(text).floor(), instant(text).ceil()), (floor, ceil), "{text}");
        }
        assert_eq!(Instant::at(86_400).to_string(), "1970-01-02T00:00:00Z");
        assert_eq!(Instant::at(86_400).milliseconds(), "1970-01-02T00:00:00.000Z");
        assert_eq!(instant("2026-10-12T08:00:00.123987Z").milliseconds(), "2026-10-12T08:00:00.123Z");
        let (start, end) = (instant("2026-10-12T08:00:00.5Z"), instant("2026-10-12T10:00:00Z"));
        assert_eq!(end.minutes_since(start), 119);
        assert_eq!(start.minutes_after(-30).to_string(), "2026-10-12T07:30:00.500Z");
    }

    #[test]
    fn counts_nanoseconds() {
        for (text, nanoseconds) in [
            ("1970-01-01T00:00:00Z", 0),
            ("2026-12-28T18:05:19.247Z", 1_798_481_119_247_000_000),
            ("1970-01-01T00:00:01.000000001Z", 1_000_000_001),
            ("1969-12-31T23:59:59.999999999Z", -1),
            ("2262-04-11T23:47:16.854775807Z", i64::MAX),
        ] {
            let moment = Instant::parse(text).expect("an instant");
            assert_eq!((moment.nanoseconds(), moment), (nanoseconds.into(), Instant::from_nanoseconds(nanoseconds)));
        }
        let late = Instant::parse("2262-04-11T23:47:16.854775808Z").expect("an instant");
        assert_eq!(late.nanoseconds(), i128::from(i64::MAX) + 1);
    }

    #[test]
    fn knows_the_hour_in_a_zone() {
        let chicago = Zone::find("America/Chicago").expect("a zone");
        let at = |date, hour| chicago.hour(Date::parse(date).expect("a date"), hour);
        let hour = |date, hour| at(date, hour).expect("an hour").to_string();
        assert_eq!(hour("2026-07-01", 6), "2026-07-01T11:00:00Z");
        assert_eq!(hour("2026-12-01", 6), "2026-12-01T12:00:00Z");
        // Clocks skip 2:00 on this day and show 1:00 twice on the other.
        assert_eq!(hour("2026-03-08", 2), "2026-03-08T08:00:00Z");
        assert_eq!(hour("2026-11-01", 1), "2026-11-01T06:00:00Z");
        assert_eq!(at("9999-12-31", 23), None);
        let next = |after| {
            let after = Instant::parse(after).expect("an instant");
            chicago.next(after, 3, 45).expect("a next time").to_string()
        };
        assert_eq!(next("2026-12-25T09:44:59.999Z"), "2026-12-25T09:45:00Z");
        assert_eq!(next("2026-12-25T09:45:00Z"), "2026-12-26T09:45:00Z");
        assert_eq!(next("2026-12-26T02:00:00Z"), "2026-12-26T09:45:00Z");
        assert_eq!(next("2026-03-07T10:00:00Z"), "2026-03-08T08:45:00Z");
        for name in ["america/chicago", "America/Nowhere", "", "CST6", "+05:00"] {
            assert_eq!(Zone::find(name), None, "{name}");
        }
    }

    #[test]
    fn knows_the_last_full_hour_in_a_zone() {
        for (zone, moment, hour) in [
            ("America/Chicago", "2026-10-12T13:00:00Z", "2026-10-12T13:00:00Z"),
            ("America/Chicago", "2026-10-12T13:59:59.999Z", "2026-10-12T13:00:00Z"),
            // It is half past there when it is a full hour here.
            ("Asia/Kolkata", "2026-10-12T13:00:00Z", "2026-10-12T12:30:00Z"),
            ("Asia/Kolkata", "2026-10-12T13:30:00.000000001Z", "2026-10-12T13:30:00Z"),
            // Clocks show 1:20 for the second time on this day.
            ("America/Chicago", "2026-11-01T07:20:00Z", "2026-11-01T07:00:00Z"),
            ("America/Chicago", "1969-12-31T23:59:59.250Z", "1969-12-31T23:00:00Z"),
        ] {
            let last = Zone::find(zone).expect("a zone").full_hour(Instant::parse(moment).expect("an instant"));
            assert_eq!(last.to_string(), hour, "{moment} in {zone}");
        }
    }
}
