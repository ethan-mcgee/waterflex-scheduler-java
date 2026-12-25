//! Strict JSON for the public API, and the one way answers and stored documents are written.
//!
//! A body is read into a tree first, and each record then takes its fields from that. What the contract does not know is
//! refused and never repaired: another field, a field given twice, a number where it wants text. A refusal names the
//! place by its path, `$.snapshot.technicians[0]`, or by line and column where the text is no JSON at all.
//!
//! [`write()`] puts a document into the form the Java scheduler writes, byte for byte. Both services hash requests and
//! read each other's rows, so they have to agree on it.

use crate::decimal::Decimal;
use crate::time::{Date, Instant};
use serde::Serialize;
use serde_json::ser::{CharEscape, CompactFormatter, Formatter, Serializer};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fmt::Display;
use std::io;
use std::ops::RangeInclusive;
use std::str::FromStr;

/// The most bytes a body or a stored document may have.
pub const MAX_BYTES: usize = 8 * 1024 * 1024;
/// How deep lists and objects may lie in each other. The contract's own go six deep.
const MAX_DEPTH: usize = 64;

/// Why a document was refused, in words for the host's developers. It becomes the message of a 400.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invalid(pub String);

/// Declares an enum with the name that the contract gives each value, for reading and for writing.
macro_rules! named {
    ($(#[$about:meta])* pub enum $kind:ident { $($(#[$note:meta])* $value:ident = $name:literal,)+ }) => {
        $(#[$about])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum $kind {
            $($(#[$note])* $value,)+
        }

        impl $kind {
            /// The value's name in the contract.
            #[must_use]
            pub fn name(self) -> &'static str {
                match self {
                    $(Self::$value => $name,)+
                }
            }

            /// The value of this name, if there is one.
            #[must_use]
            pub fn named(name: &str) -> Option<Self> {
                match name {
                    $($name => Some(Self::$value),)+
                    _ => None,
                }
            }

            /// Reads the value from its name.
            ///
            /// # Errors
            /// When the contract has no such name.
            pub fn read(node: $crate::json::Node) -> Result<Self, $crate::json::Invalid> {
                node.one_of(&[$(($name, Self::$value),)+])
            }
        }

        impl serde::Serialize for $kind {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.name())
            }
        }
    };
}
pub(crate) use named;

/// Reads a whole document with the reader of its record.
///
/// # Errors
/// When the text is not JSON or not such a record.
pub fn read<T>(text: &str, read: impl FnOnce(Node) -> Result<T, Invalid>) -> Result<T, Invalid> {
    if text.len() > MAX_BYTES {
        return Err(Invalid("The document exceeds 8 MiB".into()));
    }
    let mut parser = Parser { text, at: 0, depth: 0 };
    let value = parser.value()?;
    parser.space();
    if parser.at < text.len() {
        return Err(parser.refuse_here("Unexpected content after the JSON value"));
    }
    read(Node { value: &value, place: Place::Root })
}

/// Writes a document in its one canonical form.
///
/// # Panics
/// Never for the records of this crate: they hold nothing that JSON cannot.
#[must_use]
pub fn write<T: Serialize + ?Sized>(document: &T) -> String {
    let mut out = Vec::with_capacity(1024);
    document.serialize(&mut Serializer::with_formatter(&mut out, Canonical)).expect("a record is always JSON");
    String::from_utf8(out).expect("JSON is written as UTF-8")
}

/// The form Jackson writes: no spaces, control characters with uppercase digits, and numbers as Java prints doubles.
struct Canonical;

impl Formatter for Canonical {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        writer.write_all(java_double(value).as_bytes())
    }

    fn write_char_escape<W: ?Sized + io::Write>(&mut self, writer: &mut W, escape: CharEscape) -> io::Result<()> {
        match escape {
            CharEscape::AsciiControl(byte) => write!(writer, "\\u00{byte:02X}"),
            other => CompactFormatter.write_char_escape(writer, other),
        }
    }
}

/// A double as Java's `Double.toString` prints it: the fewest digits that name it, and at least one after the point.
/// Outside 0.001 to 10,000,000 the power of ten follows an `E`.
fn java_double(value: f64) -> String {
    if value == 0.0 {
        return if value.is_sign_negative() { "-0.0" } else { "0.0" }.into();
    }
    // Java never uses a single digit: it takes the nearest number with two.
    let shortest = format!("{value:e}");
    let scientific = if shortest.contains('.') { shortest } else { format!("{value:.1e}") };
    let (digits, power) = scientific.split_once('e').expect("a power of ten");
    if (1e-3..1e7).contains(&value.abs()) {
        let plain = format!("{value}");
        if plain.contains('.') { plain } else { plain + ".0" }
    } else {
        format!("{digits}E{power}")
    }
}

/// A parsed value. Numbers stay as they were written.
#[derive(Debug)]
enum Value<'a> {
    Null,
    Boolean(bool),
    Number(&'a str),
    Text(Cow<'a, str>),
    List(Vec<Value<'a>>),
    /// The fields by their names, each of which is there once.
    Object(Vec<(Cow<'a, str>, Value<'a>)>),
}

/// Where a value is in the document.
#[derive(Debug, Clone, Copy)]
enum Place<'a> {
    Root,
    Field(&'a Place<'a>, &'a str),
    Item(&'a Place<'a>, usize),
}

impl Place<'_> {
    fn write(&self, path: &mut String) {
        match self {
            Self::Root => path.push('$'),
            Self::Field(parent, name) => {
                parent.write(path);
                path.push('.');
                path.push_str(name);
            }
            Self::Item(parent, index) => {
                parent.write(path);
                path.push_str(&format!("[{index}]"));
            }
        }
    }
}

/// A value and where it is.
#[derive(Debug, Clone, Copy)]
pub struct Node<'a> {
    value: &'a Value<'a>,
    place: Place<'a>,
}

impl<'a> Node<'a> {
    /// A refusal that names this place, unless it is the whole document.
    pub fn refuse(&self, what: impl Display) -> Invalid {
        if let Place::Root = self.place {
            return Invalid(what.to_string());
        }
        let mut message = format!("{what} at ");
        self.place.write(&mut message);
        Invalid(message)
    }

    /// The object here, which may have these fields and no others. `label` stands before a field's name in a message
    /// about the field.
    pub fn object(self, label: &'static str, known: &[&str]) -> Result<Object<'a>, Invalid> {
        let Value::Object(fields) = self.value else { return Err(self.refuse("Expected an object")) };
        if let Some((name, _)) = fields.iter().find(|(name, _)| !known.contains(&name.as_ref())) {
            return Err(self.refuse(format_args!("Unknown field \"{name}\"")));
        }
        Ok(Object { node: self, fields, label })
    }

    /// The object here with any identifiers as its names, whose values are read like this.
    pub fn map<T>(self, read: impl Fn(Node) -> Result<T, Invalid>) -> Result<BTreeMap<String, T>, Invalid> {
        let Value::Object(fields) = self.value else { return Err(self.refuse("Expected an object")) };
        let entries = fields.iter().map(|(name, value)| {
            if !is_id(name) {
                return Err(self.refuse(format_args!("Invalid name \"{name}\"")));
            }
            let value = read(Node { value, place: Place::Field(&self.place, name) })?;
            Ok((name.clone().into_owned(), value))
        });
        entries.collect()
    }

    /// The text here.
    pub fn text(self) -> Result<String, Invalid> {
        match self.value {
            Value::Text(text) => Ok(text.clone().into_owned()),
            _ => Err(self.refuse("Expected a string")),
        }
    }

    /// Text that means something, or a refusal that says what was `wanted`.
    fn parsed<T>(self, wanted: &str, parse: impl FnOnce(&str) -> Option<T>) -> Result<T, Invalid> {
        let value = if let Value::Text(text) = self.value { parse(text) } else { None };
        value.ok_or_else(|| self.refuse(format_args!("Expected {wanted}")))
    }

    fn numeric<T: FromStr>(self, wanted: &str) -> Result<T, Invalid> {
        let value = if let Value::Number(number) = self.value { number.parse().ok() } else { None };
        value.ok_or_else(|| self.refuse(format_args!("Expected {wanted}")))
    }

    /// The whole number here.
    pub fn whole<T: FromStr>(self) -> Result<T, Invalid> {
        self.numeric("a whole number")
    }

    /// The number here.
    pub fn number(self) -> Result<f64, Invalid> {
        self.numeric("a number")
    }

    /// The truth value here.
    pub fn boolean(self) -> Result<bool, Invalid> {
        if let Value::Boolean(value) = self.value { Ok(*value) } else { Err(self.refuse("Expected true or false")) }
    }

    /// The decimal here, which is written as text.
    pub fn decimal(self) -> Result<Decimal, Invalid> {
        self.parsed("a canonical decimal string", Decimal::parse)
    }

    /// The calendar date here.
    pub fn date(self) -> Result<Date, Invalid> {
        self.parsed("a date (YYYY-MM-DD)", Date::parse)
    }

    /// The instant here.
    pub fn instant(self) -> Result<Instant, Invalid> {
        self.parsed("an RFC 3339 instant with an offset", Instant::parse)
    }

    /// The value that the contract gives one of these names.
    pub fn one_of<T: Copy>(self, names: &[(&str, T)]) -> Result<T, Invalid> {
        let all: Vec<&str> = names.iter().map(|(name, _)| *name).collect();
        let value = |text: &str| names.iter().find(|(name, _)| *name == text).map(|(_, value)| *value);
        self.parsed(&format!("one of {}", all.join(", ")), value)
    }

    /// The list here, whose items are read like this. `field` is its name in a message about an item that is null.
    pub fn list<T>(self, field: &str, read: impl Fn(Node) -> Result<T, Invalid>) -> Result<Vec<T>, Invalid> {
        let Value::List(items) = self.value else { return Err(self.refuse("Expected an array")) };
        let items = items.iter().enumerate().map(|(index, value)| match value {
            Value::Null => Err(self.refuse(format_args!("Missing {field} item"))),
            _ => read(Node { value, place: Place::Item(&self.place, index) }),
        });
        items.collect()
    }
}

/// An object whose fields are being taken.
#[derive(Debug, Clone, Copy)]
pub struct Object<'a> {
    node: Node<'a>,
    fields: &'a [(Cow<'a, str>, Value<'a>)],
    label: &'static str,
}

impl Object<'_> {
    /// A refusal of the whole object.
    pub fn refuse(&self, what: impl Display) -> Invalid {
        self.node.refuse(what)
    }

    /// The field, or `None` when it is missing or null.
    pub fn optional<'s, T>(
        &'s self,
        name: &'s str,
        read: impl FnOnce(Node<'s>) -> Result<T, Invalid>,
    ) -> Result<Option<T>, Invalid> {
        match self.fields.iter().find(|(field, _)| field == name) {
            None | Some((_, Value::Null)) => Ok(None),
            Some((_, value)) => read(Node { value, place: Place::Field(&self.node.place, name) }).map(Some),
        }
    }

    /// The field, which has to be there.
    pub fn required<'s, T>(
        &'s self,
        name: &'s str,
        read: impl FnOnce(Node<'s>) -> Result<T, Invalid>,
    ) -> Result<T, Invalid> {
        self.optional(name, read)?.ok_or_else(|| self.refuse(format_args!("Missing {}{name}", self.label)))
    }

    /// Text that may be empty.
    pub fn text(&self, name: &str) -> Result<String, Invalid> {
        self.required(name, Node::text)
    }

    /// Text with something in it.
    pub fn words(&self, name: &str) -> Result<String, Invalid> {
        let text = self.text(name)?;
        if text.chars().all(blank) { Err(self.refuse(format_args!("Blank {}{name}", self.label))) } else { Ok(text) }
    }

    /// An identifier of the host's: 1 to 128 characters with no space at either end.
    pub fn id(&self, name: &str) -> Result<String, Invalid> {
        let id = self.text(name)?;
        if is_id(&id) { Ok(id) } else { Err(self.refuse(format_args!("Invalid {}{name}", self.label))) }
    }

    /// A whole number in this range.
    pub fn whole(&self, name: &str, range: RangeInclusive<i64>) -> Result<i64, Invalid> {
        self.ranged(name, range, self.required(name, Node::whole)?)
    }

    /// A whole number in this range, or `None` when there is none.
    pub fn optional_whole(&self, name: &str, range: RangeInclusive<i64>) -> Result<Option<i64>, Invalid> {
        self.optional(name, Node::whole)?.map(|number| self.ranged(name, range, number)).transpose()
    }

    fn ranged(&self, name: &str, range: RangeInclusive<i64>, number: i64) -> Result<i64, Invalid> {
        if range.contains(&number) {
            return Ok(number);
        }
        let (least, most) = range.into_inner();
        Err(self.refuse(format_args!("{}{name} must be between {least} and {most}", self.label)))
    }

    /// A decimal that is not below 0.
    pub fn decimal(&self, name: &str) -> Result<Decimal, Invalid> {
        let number = self.required(name, Node::decimal)?;
        if number.is_negative() {
            return Err(self.refuse(format_args!("{}{name} must not be negative", self.label)));
        }
        Ok(number)
    }

    /// A list whose items are read like this.
    pub fn list<T>(&self, name: &str, read: impl Fn(Node) -> Result<T, Invalid>) -> Result<Vec<T>, Invalid> {
        let field = format!("{}{name}", self.label);
        self.required(name, |node| node.list(&field, read))
    }

    /// A list of different identifiers.
    pub fn ids(&self, name: &str) -> Result<Vec<String>, Invalid> {
        let ids = self.list(name, |item| item.text())?;
        if !ids.iter().all(|id| is_id(id)) {
            return Err(self.refuse(format_args!("Invalid {}{name} item", self.label)));
        }
        let mut sorted: Vec<&String> = ids.iter().collect();
        sorted.sort_unstable();
        if sorted.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err(self.refuse(format_args!("Duplicate {}{name} item", self.label)));
        }
        Ok(ids)
    }
}

/// Whether the text can be an identifier. Its length counts as Java counts it, in units of UTF-16.
pub(crate) fn is_id(text: &str) -> bool {
    let space = |character: Option<char>| character.is_none_or(|one| matches!(one, ' ' | '\t'..='\r'));
    !space(text.chars().next()) && !space(text.chars().next_back()) && text.encode_utf16().count() <= 128
}

/// What Java's `Character.isWhitespace` says of a character.
fn blank(character: char) -> bool {
    match character {
        '\u{1C}'..='\u{1F}' => true,
        '\u{85}' | '\u{A0}' | '\u{2007}' | '\u{202F}' => false,
        _ => character.is_whitespace(),
    }
}

struct Parser<'a> {
    text: &'a str,
    at: usize,
    depth: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    fn refuse_here(&self, what: impl Display) -> Invalid {
        let before = &self.text[..self.at];
        let line = before.matches('\n').count() + 1;
        let column = before.rsplit('\n').next().map_or(0, |last| last.chars().count()) + 1;
        Invalid(format!("{what} at line {line}, column {column}"))
    }

    fn malformed(&self, what: impl Display) -> Invalid {
        self.refuse_here(format_args!("Malformed JSON: {what}"))
    }

    fn unexpected(&self, wanted: &str) -> Invalid {
        match self.text[self.at..].chars().next() {
            Some(character) => self.malformed(format_args!("expected {wanted} and found {character:?}")),
            None => self.malformed(format_args!("expected {wanted} and found the end")),
        }
    }

    fn value(&mut self) -> Result<Value<'a>, Invalid> {
        self.space();
        match self.peek() {
            Some(b'{') => self.nested(Self::object),
            Some(b'[') => self.nested(Self::list),
            Some(b'"') => self.string().map(Value::Text),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => {
                let words = [("null", Value::Null), ("true", Value::Boolean(true)), ("false", Value::Boolean(false))];
                for (word, value) in words {
                    if self.text[self.at..].starts_with(word) {
                        self.at += word.len();
                        return Ok(value);
                    }
                }
                Err(self.unexpected("a value"))
            }
        }
    }

    fn nested(&mut self, read: fn(&mut Self) -> Result<Value<'a>, Invalid>) -> Result<Value<'a>, Invalid> {
        if self.depth == MAX_DEPTH {
            return Err(self.refuse_here(format_args!("Values lie more than {MAX_DEPTH} deep in each other")));
        }
        self.depth += 1;
        self.at += 1;
        let value = read(self);
        self.depth -= 1;
        value
    }

    /// Whether another item follows, after the comma that has to stand between two.
    fn more(&mut self, first: bool, end: u8, wanted: &str) -> Result<bool, Invalid> {
        self.space();
        if self.peek() == Some(end) {
            self.at += 1;
            return Ok(false);
        }
        if !first {
            if self.peek() != Some(b',') {
                return Err(self.unexpected(wanted));
            }
            self.at += 1;
        }
        Ok(true)
    }

    fn list(&mut self) -> Result<Value<'a>, Invalid> {
        let mut items = Vec::new();
        while self.more(items.is_empty(), b']', "a comma or the end of the array")? {
            items.push(self.value()?);
        }
        Ok(Value::List(items))
    }

    fn object(&mut self) -> Result<Value<'a>, Invalid> {
        let mut fields = Vec::new();
        while self.more(fields.is_empty(), b'}', "a comma or the end of the object")? {
            self.space();
            if self.peek() != Some(b'"') {
                return Err(self.unexpected("a field name"));
            }
            let name = self.string()?;
            self.space();
            if self.peek() != Some(b':') {
                return Err(self.unexpected("a colon"));
            }
            self.at += 1;
            fields.push((name, self.value()?));
        }
        fields.sort_unstable_by(|(one, _), (other, _)| one.cmp(other));
        if let Some(twice) = fields.windows(2).find(|pair| pair[0].0 == pair[1].0) {
            return Err(self.refuse_here(format_args!("Duplicate field '{}' in the object that ends", twice[0].0)));
        }
        Ok(Value::Object(fields))
    }

    fn digits(&mut self) -> Result<(), Invalid> {
        if !matches!(self.peek(), Some(b'0'..=b'9')) {
            return Err(self.unexpected("a digit"));
        }
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.at += 1;
        }
        Ok(())
    }

    fn number(&mut self) -> Result<Value<'a>, Invalid> {
        let start = self.at;
        if self.peek() == Some(b'-') {
            self.at += 1;
        }
        if self.peek() == Some(b'0') {
            self.at += 1;
            if matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.malformed("a number begins with 0"));
            }
        } else {
            self.digits()?;
        }
        if self.peek() == Some(b'.') {
            self.at += 1;
            self.digits()?;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.at += 1;
            }
            self.digits()?;
        }
        Ok(Value::Number(&self.text[start..self.at]))
    }

    fn string(&mut self) -> Result<Cow<'a, str>, Invalid> {
        self.at += 1;
        let start = self.at;
        let mut changed: Option<String> = None;
        let mut copied = start;
        loop {
            match self.peek() {
                None => return Err(self.unexpected("the end of the text")),
                Some(b'"') => {
                    let rest = &self.text[copied..self.at];
                    self.at += 1;
                    return Ok(match changed {
                        None => Cow::Borrowed(rest),
                        Some(text) => Cow::Owned(text + rest),
                    });
                }
                Some(b'\\') => {
                    let text = changed.get_or_insert_default();
                    text.push_str(&self.text[copied..self.at]);
                    self.at += 1;
                    let character = self.escape()?;
                    text.push(character);
                    copied = self.at;
                }
                Some(..=0x1F) => return Err(self.malformed("a control character in text has to be escaped")),
                Some(_) => self.at += 1,
            }
        }
    }

    fn escape(&mut self) -> Result<char, Invalid> {
        let character = match self.peek() {
            Some(b'u') => {
                self.at += 1;
                return self.unicode();
            }
            Some(b'"') => '"',
            Some(b'\\') => '\\',
            Some(b'/') => '/',
            Some(b'b') => '\u{8}',
            Some(b'f') => '\u{C}',
            Some(b'n') => '\n',
            Some(b'r') => '\r',
            Some(b't') => '\t',
            _ => return Err(self.unexpected("an escaped character")),
        };
        self.at += 1;
        Ok(character)
    }

    fn unit(&mut self) -> Result<u32, Invalid> {
        let digits =
            self.text.as_bytes().get(self.at..self.at + 4).filter(|four| four.iter().all(u8::is_ascii_hexdigit));
        let digits =
            digits.and_then(|four| std::str::from_utf8(four).ok()).and_then(|four| u32::from_str_radix(four, 16).ok());
        let unit = digits.ok_or_else(|| self.unexpected("four hexadecimal digits"))?;
        self.at += 4;
        Ok(unit)
    }

    fn unicode(&mut self) -> Result<char, Invalid> {
        let first = self.unit()?;
        let mut code = first;
        if (0xD800..0xDC00).contains(&first) && self.text[self.at..].starts_with("\\u") {
            self.at += 2;
            let second = self.unit()?;
            if (0xDC00..0xE000).contains(&second) {
                code = 0x10000 + ((first - 0xD800) << 10) + (second - 0xDC00);
            }
        }
        char::from_u32(code).ok_or_else(|| self.malformed("half of a character"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_text_as_jackson_does() {
        let texts = [
            ("plain é 😀 / '", "plain é 😀 / '"),
            ("\" \\ \u{8} \u{C} \n \r \t", r#"\" \\ \b \f \n \r \t"#),
            // Uppercase digits, and nothing above the control characters is escaped.
            ("\u{0} \u{1F} \u{7F} \u{2028}", "\\u0000 \\u001F \u{7F} \u{2028}"),
        ];
        for (text, written) in texts {
            let written = format!("\"{written}\"");
            assert_eq!(write(text), written);
            assert_eq!(read(&written, |node| node.text()), Ok(text.into()));
        }
    }

    #[test]
    fn writes_doubles_as_java_does() {
        for (value, text) in [
            (0.0, "0.0"),
            (-0.0, "-0.0"),
            (41.0, "41.0"),
            (-96.010_205, "-96.010205"),
            (0.1 + 0.2, "0.30000000000000004"),
            (0.001, "0.001"),
            (0.000_999, "9.99E-4"),
            (0.000_01, "1.0E-5"),
            (9_999_999.5, "9999999.5"),
            (1e7, "1.0E7"),
            (1.5e300, "1.5E300"),
            // The smallest double, for which one digit would do.
            (5e-324, "4.9E-324"),
        ] {
            assert_eq!(write(&value), text);
        }
    }

    #[test]
    fn reads_every_form_of_json() {
        let text = |body| read(body, |node| node.text());
        assert_eq!(text(r#" "\u0041\/\u00e9\uD83D\uDE00" "#), Ok("A/é😀".into()));
        for (body, number) in [("0", 0.0), ("-0", 0.0), ("4.125e1", 41.25), ("4125E-2", 41.25), ("1e+1", 10.0)] {
            assert_eq!(read(body, |node| node.number()), Ok(number), "{body}");
        }
        let numbers = |node: Node| node.object("", &["a"])?.list("a", |item| item.whole::<i64>());
        assert_eq!(read("\r\n{ \"\\u0061\" :\t[ 1 , 2 ] } ", numbers), Ok(vec![1, 2]));
        assert_eq!(read(r#"{"a":[]}"#, numbers), Ok(vec![]));
    }

    #[test]
    fn refuses_what_is_not_json() {
        let refused = |body: &str| read(body, |_| Ok(())).expect_err(body).0;
        for (body, what) in [
            ("", "expected a value and found the end at line 1, column 1"),
            ("nul", "expected a value and found 'n' at line 1, column 1"),
            ("[1,]", "expected a value and found ']' at line 1, column 4"),
            ("[1 2]", "expected a comma or the end of the array and found '2' at line 1, column 4"),
            ("{\"a\" 1}", "expected a colon and found '1' at line 1, column 6"),
            ("{\"a\":1,}", "expected a field name and found '}' at line 1, column 8"),
            ("{a:1}", "expected a field name and found 'a' at line 1, column 2"),
            ("01", "a number begins with 0 at line 1, column 2"),
            ("-", "expected a digit and found the end at line 1, column 2"),
            ("1.", "expected a digit and found the end at line 1, column 3"),
            ("1e", "expected a digit and found the end at line 1, column 3"),
            ("\"é", "expected the end of the text and found the end at line 1, column 3"),
            ("\"\n\"", "a control character in text has to be escaped at line 1, column 2"),
            (r#""\x""#, "expected an escaped character and found 'x' at line 1, column 3"),
            (r#""\u12G4""#, "expected four hexadecimal digits and found '1' at line 1, column 4"),
            (r#""\uD83D""#, "half of a character at line 1, column 8"),
            (r#""\uD83D\u0041""#, "half of a character at line 1, column 14"),
        ] {
            assert_eq!(refused(body), format!("Malformed JSON: {what}"));
        }
    }
}
