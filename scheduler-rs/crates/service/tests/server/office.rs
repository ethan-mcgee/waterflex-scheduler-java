//! A host that books: its records, its calls and what the scheduler keeps of them.

use crate::host::{Answer, Host, Roads, request};
use axum::http::Method;
use serde_json::{Value, json};
use service::booking::state::DayState;
use service::json::read;
use service::time::Instant;
use std::sync::Arc;
use uuid::Uuid;

/// A host with its records of one date or several, and the roads between its customers.
pub struct Office {
    pub host: Host,
    pub roads: Arc<Roads>,
    /// The facts as the host sends them.
    pub facts: Value,
    /// The dates that it plans, the first of which is the day after tomorrow.
    pub dates: Vec<String>,
}

/// The moment this many minutes after another one.
pub fn later(moment: &str, minutes: i64) -> String {
    Instant::parse(moment).expect("a moment").minutes_after(minutes).to_string()
}

pub fn text(value: &Value) -> &str {
    value.as_str().expect("a text")
}

pub fn list(value: &Value) -> &Vec<Value> {
    value.as_array().expect("a list")
}

/// A job at the edge of the town that a day of this length and place leaves room for.
pub fn job(id: &str, minutes: i64) -> Value {
    json!({ "id": id, "serviceId": "service", "durationMinutes": minutes, "location": { "lat": 41.23, "lng": -96.05 } })
}

impl Office {
    pub async fn new(visits: usize, technicians: usize, settings: &[(&str, &str)]) -> Self {
        let roads = Roads::new(&format!("map-{}", Uuid::new_v4()));
        let metros = format!("omaha={}", roads.serve().await);
        let host = Host::start(&[&[("ROUTING_METRO_URLS", metros.as_str())], settings].concat()).await;
        Self::of(host, roads, visits, technicians)
    }

    pub fn of(host: Host, roads: Arc<Roads>, visits: usize, technicians: usize) -> Self {
        let day = request("omaha", visits, technicians, json!({}));
        Self { host, roads, facts: day["snapshot"].clone(), dates: vec![text(&day["serviceDate"]).into()] }
    }

    /// Plans the next dates too, on which everybody works and nobody has a visit yet.
    pub fn extend(&mut self, days: i64) {
        let first = list(&self.facts["technicianDays"]).clone();
        for number in 1..=days {
            let next = |value: &Value| later(text(value), number * 1440);
            for day in &first {
                let mut day = day.clone();
                day["shift"] = json!({ "start": next(&day["shift"]["start"]), "end": next(&day["shift"]["end"]) });
                day["serviceDate"] = text(&day["shift"]["start"])[..10].into();
                self.facts["technicianDays"].as_array_mut().expect("a list").push(day);
            }
            self.dates.push(later(&format!("{}T00:00:00Z", self.dates[0]), number * 1440)[..10].into());
        }
    }

    /// A request for offers on all dates.
    pub fn search(&self, job: &Value) -> Value {
        json!({
            "requestId": Uuid::new_v4().to_string(), "job": job,
            "horizon": { "firstDate": self.dates[0], "lastDate": self.dates.last() },
            "offerLimit": 4, "windowHours": 2, "snapshot": self.facts,
        })
    }

    /// A request for offers on this date alone.
    pub fn search_on(&self, date: &str, job: &Value) -> Value {
        let mut request = self.search(job);
        request["horizon"] = json!({ "firstDate": date, "lastDate": date });
        for name in ["technicianDays", "appointments"] {
            request["snapshot"][name].as_array_mut().expect("a list").retain(|record| record["serviceDate"] == date);
        }
        request
    }

    pub async fn post(&self, path: &str, body: &Value) -> Answer {
        self.host.call(Method::POST, &format!("/api/v1/booking/{path}"), Some(&self.host.token), body.to_string()).await
    }

    pub async fn offers(&self, job: &Value) -> Value {
        let answer = self.post("offers", &self.search(job)).await;
        assert_eq!(answer.status, 201, "{answer:?}");
        answer.json()
    }

    pub async fn select(&self, offer: &str) -> Answer {
        self.post(&format!("offers/{offer}/select"), &json!({ "requestId": Uuid::new_v4().to_string() })).await
    }

    pub async fn release(&self, offer: &str) -> Answer {
        self.post(&format!("offers/{offer}/release"), &json!({ "requestId": Uuid::new_v4().to_string() })).await
    }

    /// Confirms a slot with the facts of this date.
    pub async fn confirm(&self, slot: &str, date: &str) -> Answer {
        let mut facts = self.facts.clone();
        for list in ["technicianDays", "appointments"] {
            facts[list].as_array_mut().expect("a list").retain(|record| record["serviceDate"] == date);
        }
        let request = json!({ "requestId": Uuid::new_v4().to_string(), "snapshot": facts });
        self.post(&format!("holds/{slot}/confirm"), &request).await
    }

    /// The version and the state of a date in the store, in which everything has to fit together.
    pub async fn day(&self, date: &str) -> (i32, Value) {
        let select = r#"SELECT version, "stateJson"::text FROM api_booking_day
            WHERE "tenantId" = $1 AND "metroId" = 'omaha' AND "serviceDate" = $2::text::date"#;
        let row = self.host.database.query_opt(select, &[&self.host.tenant, &date]).await.expect("the store");
        row.map_or((0, Value::Null), |row| {
            let state = row.get::<_, Option<&str>>(1).map(|state| {
                read(state, DayState::read).unwrap_or_else(|_| panic!("{state}"));
                serde_json::from_str(state).expect("JSON")
            });
            (row.get(0), state.unwrap_or_default())
        })
    }

    /// How the offers of a search and all of them together stand in the store.
    pub async fn standing(&self, set: &Value) -> (String, Vec<String>) {
        let select = r#"SELECT s.status, array(SELECT o.status FROM api_booking_offer o
                WHERE o."tenantId" = s."tenantId" AND o."offerSetId" = s.id ORDER BY o."windowStart", o.id)
            FROM api_booking_offer_set s WHERE s."tenantId" = $1 AND s.id = $2"#;
        let row = self.host.database.query_one(select, &[&self.host.tenant, &text(&set["offerSetId"])]).await;
        let row = row.expect("the offers");
        (row.get(0), row.get(1))
    }

    /// Lets somebody else be faster when a call wants to write a date for which this is true. `tries` is a sequence.
    pub async fn race(&self, when: &str) {
        let race = format!(
            r#"DROP SEQUENCE IF EXISTS tries; CREATE SEQUENCE tries; GRANT ALL ON SEQUENCE tries TO PUBLIC;
            CREATE OR REPLACE FUNCTION race() RETURNS TRIGGER LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW."stateJson" = OLD."stateJson" AND {when} THEN NEW.version = NEW.version + 1; END IF;
                RETURN NEW;
            END $$;
            CREATE OR REPLACE TRIGGER race BEFORE UPDATE ON api_booking_day FOR EACH ROW EXECUTE FUNCTION race();"#
        );
        self.host.database.batch_execute(&race).await.expect("a trigger");
    }

    /// The last number that the sequence of the race has given.
    pub async fn tries(&self) -> i64 {
        self.host.database.query_one("SELECT last_value FROM tries", &[]).await.expect("the tries").get(0)
    }

    pub async fn change(&self, change: &str) {
        assert!(self.host.database.execute(change, &[&self.host.tenant]).await.expect("the store") > 0, "{change}");
    }

    /// Lets the time of all slots be over that are held now.
    pub async fn wait_for_the_end(&self) {
        self.change(
            r#"UPDATE api_booking_offer_set SET "expiresAt" = "expiresAt" - interval '1 hour' WHERE "tenantId" = $1"#,
        )
        .await;
        self.change(
            r#"UPDATE api_booking_day SET "stateJson" = regexp_replace("stateJson"::text,
                '"expiresAt": "[^"]*"', '"expiresAt": "2026-10-12T12:00:00Z"', 'g')::jsonb WHERE "tenantId" = $1"#,
        )
        .await;
    }

    /// The appointments of a technician on the first date, in the order that the host has.
    pub fn order(&self, technician: &str) -> Vec<&str> {
        let own = list(&self.facts["appointments"]).iter().filter(|visit| visit["technicianId"] == technician);
        let mut own: Vec<&Value> = own.collect();
        own.sort_by_key(|visit| visit["sequence"].as_i64());
        own.into_iter().map(|visit| text(&visit["id"])).collect()
    }

    /// Writes a receipt into the host's records. `job` is what it books.
    pub fn write(&mut self, receipt: &Value, job: &Value, window: &Value) {
        let mut known = std::mem::take(self.facts["appointments"].as_array_mut().expect("a list"));
        let days: Vec<&Value> = list(&receipt["technicianDays"]).iter().map(|day| &day["technicianId"]).collect();
        for assignment in list(&receipt["assignments"]) {
            let old = known.iter().position(|visit| visit["id"] == assignment["appointmentId"]);
            let mut visit = old.map_or_else(
                || {
                    let mut visit = job.clone();
                    visit["window"] = window.clone();
                    visit
                },
                |old| known.swap_remove(old),
            );
            for name in ["technicianId", "serviceDate", "sequence", "plannedStart"] {
                visit[name] = assignment[name].clone();
            }
            known.push(visit);
        }
        self.facts["appointments"] = known.into();
        for day in self.facts["technicianDays"].as_array_mut().expect("a list") {
            if days.contains(&&day["technicianId"]) {
                day["lastModified"] = Instant::now().to_string().into();
            }
        }
    }

    /// Leaves out the second pass, so that no visit is moved.
    pub fn stand_still(&mut self) {
        self.facts["policy"]["bookingRefinementMs"] = 0.into();
        self.facts["policy"]["regularWindowThreshold"] = 0.into();
    }

    /// Searches for a job and chooses the offer of this number. Gives the slot and who has it.
    pub async fn book(&self, job: &Value, number: usize) -> (String, String) {
        let set = self.offers(job).await;
        let hold = self.select(text(&set["offers"][number]["offerId"])).await;
        assert_eq!(hold.status, 200, "{hold:?}");
        let slot = text(&hold.json()["holdId"]).to_owned();
        let (_, state) = self.day(&self.dates[0]).await;
        let technician = text(&state["holds"][&slot]["technicianId"]).to_owned();
        (slot, technician)
    }

    /// Changes the technician-day of somebody on the first date, as the host would.
    pub fn change_day(&mut self, technician: &str, change: impl FnOnce(&mut Value)) {
        let days = self.facts["technicianDays"].as_array_mut().expect("a list");
        let day = days.iter_mut().find(|day| day["technicianId"] == technician).expect("the technician-day");
        change(day);
        day["lastModified"] = Instant::now().to_string().into();
    }

    /// How the offer of a slot stands in the store.
    pub async fn status(&self, slot: &str) -> String {
        let select = r#"SELECT status FROM api_booking_offer WHERE "tenantId" = $1 AND "holdId" = $2"#;
        self.host.database.query_one(select, &[&self.host.tenant, &slot]).await.expect("the offer").get(0)
    }
}

/// The IDs of the visits on each route of a date's state.
pub fn routes(state: &Value) -> Vec<Vec<&str>> {
    let technicians = state["technicians"].as_object().expect("technicians");
    technicians.values().map(|technician| list(&technician["route"]).iter().map(text).collect()).collect()
}

pub fn holds(state: &Value) -> Vec<(&String, &Value)> {
    state["holds"].as_object().expect("slots").iter().collect()
}
