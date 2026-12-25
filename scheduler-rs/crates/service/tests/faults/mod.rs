//! Checks what a reader says of documents with a single fault.

use service::json::Invalid;

/// Puts one text for another in a document that is sound, and compares what the reader then says.
pub fn refuses<T>(sound: &str, read: impl Fn(&str) -> Result<T, Invalid>, faults: &[(&str, &str, &str)]) {
    assert_eq!(read(sound).err(), None);
    let mut wrong = Vec::new();
    for (old, new, what) in faults {
        assert!(sound.contains(old), "{old} is not in the document");
        let said = read(&sound.replacen(old, new, 1)).err().map(|Invalid(message)| message);
        if said.as_deref() != Some(what) {
            wrong.push(format!("{new} for {old}: {said:?}, not {what:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
