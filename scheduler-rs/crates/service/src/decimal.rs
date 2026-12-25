//! Exact decimal numbers: money, rates and percentages. The contract writes them as text, so that no one rounds them.

use serde::{Serialize, Serializer};

/// A decimal in its one canonical form: `-1.25`, with no exponent, no zeros that change nothing and no `-0`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decimal(String);

impl Decimal {
    /// Reads a canonical decimal, or `None` when the text is none.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let unsigned = text.strip_prefix('-').unwrap_or(text);
        let (whole, fraction) = unsigned.split_once('.').map_or((unsigned, None), |(whole, rest)| (whole, Some(rest)));
        let digits = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
        let canonical = digits(whole)
            && fraction.is_none_or(digits)
            && (whole == "0" || !whole.starts_with('0'))
            && fraction.is_none_or(|fraction| !fraction.ends_with('0'))
            && text != "-0";
        canonical.then(|| Self(text.into()))
    }

    /// Whether the number is below 0.
    #[must_use]
    pub fn is_negative(&self) -> bool {
        self.0.starts_with('-')
    }

    /// The digits before and after the point, without the sign.
    fn parts(&self) -> (&str, &str) {
        let unsigned = self.0.trim_start_matches('-');
        unsigned.split_once('.').unwrap_or((unsigned, ""))
    }

    /// Whether the number is above this whole one.
    #[must_use]
    pub fn exceeds(&self, whole: i64) -> bool {
        let (digits, fraction) = self.parts();
        !self.is_negative()
            && digits.parse::<i64>().map_or(true, |number| number > whole || (number == whole && !fraction.is_empty()))
    }

    /// The number in units of a ten-thousandth, or `None` when it is below 0, has more than four places or is too large.
    #[must_use]
    pub fn ten_thousandths(&self) -> Option<i64> {
        let (whole, fraction) = self.parts();
        if self.is_negative() || fraction.len() > 4 {
            return None;
        }
        format!("{whole}{fraction:0<4}").parse().ok()
    }

    /// This many times `amount`, neither below 0: the whole part, and whether anything is left over. `None` when that is
    /// too large. Exact for any number of digits.
    fn times(&self, amount: i64) -> Option<(i64, bool)> {
        let (whole, fraction) = self.parts();
        let (mut carry, mut rest) = (0_i128, false);
        for digit in fraction.bytes().rev() {
            let sum = i128::from(amount) * i128::from(digit - b'0') + carry;
            (carry, rest) = (sum / 10, rest || sum % 10 != 0);
        }
        let product = whole.parse::<i64>().ok()?.checked_mul(amount)?;
        Some((product.checked_add(i64::try_from(carry).ok()?)?, rest))
    }

    /// `amount` raised by this share of it, rounded down; at most what 64 bits hold. An amount of 0 or less stays as it
    /// is.
    #[must_use]
    pub fn raise(&self, amount: i64) -> i64 {
        if amount <= 0 {
            return amount;
        }
        self.times(amount).and_then(|(more, _)| amount.checked_add(more)).unwrap_or(i64::MAX)
    }

    /// `seconds` made longer by this share of them, in minutes rounded up; at most what 64 bits hold.
    #[must_use]
    pub fn longer_minutes(&self, seconds: i64) -> i64 {
        let longer = self.times(seconds).and_then(|(more, rest)| Some((seconds.checked_add(more)?, rest)));
        longer.map_or(i64::MAX, |(whole, rest)| whole / 60 + i64::from(rest || whole % 60 != 0))
    }
}

impl Serialize for Decimal {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decimal(text: &str) -> Decimal {
        Decimal::parse(text).expect("a decimal")
    }

    #[test]
    fn reads_canonical_decimals_only() {
        for text in ["0", "7", "10", "0.5", "-0.25", "-3", "123456789012345678901234567890.1"] {
            assert_eq!(decimal(text).0, text);
        }
        for text in ["00", "01", "1.0", "0.50", "-0", "-0.0", "007.5"] {
            assert_eq!(Decimal::parse(text), None, "{text}");
        }
        for text in ["", "-", ".5", "5.", "1,5", " 1", "1e3", "+1", "--1", "1.2.3", "٣"] {
            assert_eq!(Decimal::parse(text), None, "{text}");
        }
    }

    #[test]
    fn compares_with_whole_numbers() {
        for (text, above) in [("0.99", false), ("1", false), ("1.01", true), ("2", true), ("-5", false)] {
            assert_eq!(decimal(text).exceeds(1), above, "{text}");
        }
        assert!(decimal("99999999999999999999").exceeds(i64::MAX));
    }

    #[test]
    fn scales_rates() {
        assert_eq!(decimal("30").ten_thousandths(), Some(300_000));
        assert_eq!(decimal("0.6725").ten_thousandths(), Some(6_725));
        assert_eq!(decimal("0.67251").ten_thousandths(), None);
        assert_eq!(decimal("-1").ten_thousandths(), None);
        assert_eq!(decimal("99999999999999999999").ten_thousandths(), None);
    }

    #[test]
    fn rounds_exactly() {
        // As floating point, 1.1 times 100 is a little more than 110, and 2% of 50 a little more than 1.
        assert_eq!(decimal("0.1").raise(100), 110);
        assert_eq!(decimal("0.02").raise(50), 51);
        assert_eq!(decimal("0.019999999999999999999999").raise(50), 50);
        assert_eq!(decimal("0").raise(17), 17);
        assert_eq!(decimal("1").raise(17), 34);
        assert_eq!(decimal("0.5").raise(0), 0);
        assert_eq!(decimal("0.1").longer_minutes(600), 11);
        assert_eq!(decimal("0.100000000000000000000001").longer_minutes(600), 12);
        assert_eq!(decimal("0").longer_minutes(61), 2);
        assert_eq!(decimal("99999999999999999999").longer_minutes(60), i64::MAX);
        for (percent, seconds) in (0..100).flat_map(|percent| (0..400).map(move |seconds| (percent, seconds * 7))) {
            let text = format!("{}.{:02}", percent / 100, percent);
            let canonical = text.trim_end_matches('0').trim_end_matches('.');
            let expected = (seconds * (100 + percent) + 5_999) / 6_000;
            assert_eq!(decimal(canonical).longer_minutes(seconds), expected, "{canonical} of {seconds}");
        }
    }
}
