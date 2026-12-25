//! Lines on standard output about what the scheduler does and what goes wrong.

use crate::time::Instant;
use std::fmt::Display;
use std::io::{Write, stdout};

/// Tells what happens.
pub fn info(what: impl Display) {
    line("INFO", &what);
}

/// Tells of something that failed and can go better next time.
pub fn warn(what: impl Display) {
    line("WARN", &what);
}

/// Tells of something that has to be repaired.
pub fn error(what: impl Display) {
    line("ERROR", &what);
}

fn line(level: &str, what: &dyn Display) {
    let what = what.to_string().replace(char::is_control, " ");
    // There is nobody to tell that nobody reads this.
    let _ = writeln!(stdout(), "{} {level:>5} {what}", Instant::now());
}
