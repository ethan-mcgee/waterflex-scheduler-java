//! What the day format refuses. A day comes from another program, so whatever it leaves out or gets wrong is named, never
//! guessed.

use engine::day::Day;
use serde_json::{Value, json};

/// A valid day that uses every supported field.
fn day() -> Value {
    json!({
        "version": 1,
        "name": "a day",
        "rates": { "regularHourly": 300_000, "overtimeHourly": 450_000, "mileagePerMile": 6_700 },
        "arrivalBuffer": { "percent": 25, "minMinutes": 15, "maxMinutes": 60 },
        "technicians": [{
            "id": "t",
            "shift": [28_800, 61_200],
            "maxPaidMinutes": 540,
            "maxOvertimeMinutes": 30,
            "services": ["s"],
            "absences": [[50_400, 54_000]],
            "lunch": { "window": [39_600, 46_800], "minutes": 30, "order": "LUNCH_THEN_DRIVE" },
            "route": [0],
            "locked": 1
        }],
        "visits": [
            { "id": "a", "service": "s", "minutes": 60, "window": [32_400, 39_600] },
            { "id": "b", "service": "s", "minutes": 60, "window": [32_400, 39_600] }
        ],
        "onward": [[[10, 5_000], null], [null, [3, 900]], [[3, 900], null]],
        "homeward": [[[10, 5_000]], [null]]
    })
}

fn refusal(day: &Value) -> Option<String> {
    Day::from_json(&day.to_string()).err().map(|refused| refused.0)
}

/// Every path to an object in the day, as JSON pointers.
fn objects(value: &Value, path: &str, found: &mut Vec<String>) {
    match value {
        Value::Object(fields) => {
            found.push(path.into());
            fields.iter().for_each(|(name, field)| objects(field, &format!("{path}/{name}"), found));
        }
        Value::Array(items) => {
            items.iter().enumerate().for_each(|(index, item)| objects(item, &format!("{path}/{index}"), found));
        }
        _ => {}
    }
}

#[test]
fn a_day_survives_writing_and_reading() {
    let read = Day::from_json(&day().to_string()).expect("a valid day");
    assert_eq!(serde_json::to_value(&read).expect("a written day"), day());
}

#[test]
fn every_field_must_be_given_and_known() {
    let (whole, mut paths, mut left_out) = (day(), Vec::new(), 0);
    objects(&whole, "", &mut paths);
    for path in paths {
        let fields = whole.pointer(&path).and_then(Value::as_object).expect("an object");
        for name in fields.keys() {
            let mut without = day();
            without.pointer_mut(&path).and_then(Value::as_object_mut).expect("an object").remove(name);
            let message = refusal(&without).unwrap_or_else(|| panic!("a day without {path}/{name} is accepted"));
            assert!(message.contains(&format!("missing field `{name}`")), "{path}/{name}: {message}");
            left_out += 1;
        }
        let mut with = day();
        with.pointer_mut(&path).expect("an object")["surprise"] = json!(1);
        assert!(refusal(&with).is_some_and(|message| message.contains("surprise")), "an unknown field in {path}");
    }
    assert!(left_out > 30);
}

#[test]
fn a_field_the_engine_cannot_honor_yet_is_refused_by_name() {
    for (path, name) in
        [("/technicians/0", "capacity"), ("/visits/1", "prize"), ("/visits/1", "load"), ("/visits/1", "startsWith")]
    {
        let mut with = day();
        with.pointer_mut(path).expect("an object")[name] = json!(5);
        let message = refusal(&with).unwrap_or_else(|| panic!("{name} is accepted"));
        assert!(message.contains(&format!("{name} is not supported yet")), "{name}: {message}");
    }
}

#[test]
fn the_regular_minutes_may_be_given() {
    let with = |minutes: Value| {
        let mut with = day();
        with["technicians"][0]["regularMinutes"] = minutes;
        with
    };
    let read = Day::from_json(&with(json!(400)).to_string()).expect("a valid day");
    assert_eq!(serde_json::to_value(&read).expect("a written day"), with(json!(400)));
    assert!(refusal(&with(json!(-1))).is_some_and(|message| message.contains("regularMinutes")));
}

#[test]
fn a_value_that_breaks_the_contract_is_refused_by_name() {
    for (path, value, named) in [
        ("/version", json!(2), "version"),
        ("/rates/regularHourly", json!(-1), "regularHourly"),
        ("/rates/mileagePerMile", json!(250_001), "mileagePerMile"),
        ("/arrivalBuffer/percent", json!(51), "percent"),
        ("/arrivalBuffer/minMinutes", json!(61), "minMinutes"),
        ("/technicians", json!([]), "technicians"),
        ("/technicians/0/shift", json!([61_200, 28_800]), "shift"),
        ("/technicians/0/shift", json!([28_800.5, 61_200]), "not a day"),
        ("/technicians/0/maxPaidMinutes", json!(1_441), "maxPaidMinutes"),
        ("/technicians/0/maxPaidMinutes", json!(null), "not a day"),
        ("/technicians/0/absences/0", json!([39_600, 43_200]), "lunch window"),
        ("/technicians/0/lunch/minutes", json!(121), "lunch"),
        ("/technicians/0/lunch/order", json!("EITHER"), "EITHER"),
        ("/technicians/0/route", json!([0, 0]), "route"),
        ("/technicians/0/route", json!([2]), "route"),
        ("/technicians/0/locked", json!(2), "locked"),
        ("/visits/1/id", json!("a"), "repeated"),
        ("/visits/1/minutes", json!(0), "minutes"),
        ("/visits/1/window", json!([32_400, 32_400]), "window"),
        ("/onward", json!([[null, null], [null, null]]), "onward"),
        ("/homeward/0", json!([null, null]), "homeward"),
        ("/homeward/0/0", json!([-1, 5]), "not a day"),
        ("/homeward/0/0", json!([4_000_000_000_u32, 5]), "homeward"),
    ] {
        let mut wrong = day();
        *wrong.pointer_mut(path).expect("a value") = value.clone();
        let message = refusal(&wrong).unwrap_or_else(|| panic!("{path} = {value} is accepted"));
        assert!(message.contains(named), "{path} = {value}: {message}");
    }
}
