//! Requests for a daily proposal and for a repair.

use crate::facts::{Snapshot, Window};
use crate::json::{self, Invalid, Node, named};
use crate::time::Date;
use serde::Serialize;
use sha2::{Digest, Sha256};

named! {
    /// The operations whose requests can be sent, polled and cancelled.
    pub enum Operation {
        /// `POST /api/v1/daily/proposals`
        DailyProposal = "DAILY_PROPOSAL",
        /// `POST /api/v1/repairs/proposals`
        RepairProposal = "REPAIR_PROPOSAL",
    }
}

/// A technician's time off that the day was planned without.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Absence {
    /// Who is off.
    pub technician_id: String,
    /// The date.
    pub service_date: Date,
    /// When.
    pub window: Window,
}

impl Absence {
    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("absence.", &["technicianId", "serviceDate", "window"])?;
        Ok(Self {
            technician_id: object.id("technicianId")?,
            service_date: object.required("serviceDate", Node::date)?,
            window: object.required("window", Window::read)?,
        })
    }
}

/// What a proposal is for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub enum Task {
    /// To improve the plan of this date.
    #[serde(rename = "serviceDate")]
    Day(Date),
    /// To cover this absence.
    #[serde(rename = "absence")]
    Repair(Absence),
}

/// A request for a proposal. All its technician-days are on the same date.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// The host's ID for the request, a UUID. The same request sent again gets the same answer.
    pub request_id: String,
    /// What it asks for.
    #[serde(flatten)]
    pub task: Task,
    /// The facts.
    pub snapshot: Snapshot,
}

impl Request {
    /// Reads the body of a request.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(operation: Operation, body: &str) -> Result<Self, Invalid> {
        json::read(body, |node| {
            let task = if operation == Operation::DailyProposal { "serviceDate" } else { "absence" };
            let object = node.object("", &["requestId", task, "snapshot"])?;
            let request = Self {
                request_id: request_id(&object.text("requestId")?).ok_or_else(|| object.refuse(REQUEST_ID))?,
                task: match operation {
                    Operation::DailyProposal => Task::Day(object.required(task, Node::date)?),
                    Operation::RepairProposal => Task::Repair(object.required(task, Absence::read)?),
                },
                snapshot: object.required("snapshot", Snapshot::read)?,
            };
            let days = &request.snapshot.technician_days;
            if let Task::Repair(Absence { technician_id, service_date, .. }) = &request.task
                && !days.iter().any(|day| day.technician_id == *technician_id && day.service_date == *service_date)
            {
                return Err(object.refuse("Absent technician-day is not in the snapshot"));
            }
            if let Some(day) = days.iter().find(|day| day.service_date != request.date()) {
                let (technician, date) = (&day.technician_id, day.service_date);
                return Err(object.refuse(format_args!("Technician-day {technician} on {date} is outside serviceDate")));
            }
            Ok(request)
        })
    }

    /// The date whose routes the request is about.
    #[must_use]
    pub fn date(&self) -> Date {
        match &self.task {
            Task::Day(date) => *date,
            Task::Repair(absence) => absence.service_date,
        }
    }

    /// The time off to cover, in a repair.
    #[must_use]
    pub fn absence(&self) -> Option<&Absence> {
        if let Task::Repair(absence) = &self.task { Some(absence) } else { None }
    }

    /// A digest of the facts that the answer depends on.
    #[must_use]
    pub fn revision(&self) -> String {
        let absence = self.absence().map_or_else(String::new, |absence| json::write(absence) + "\n");
        digest(&(absence + &json::write(&self.snapshot)))
    }
}

/// What is wrong with a request ID that is not [one](request_id).
pub const REQUEST_ID: &str = "requestId must be a lowercase canonical UUID";

/// The text as a request ID, which has to be a UUID in lowercase with its hyphens.
#[must_use]
pub fn request_id(text: &str) -> Option<String> {
    let uuid = text.len() == 36
        && text.bytes().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        });
    uuid.then(|| text.into())
}

/// The SHA-256 of a text in lowercase hexadecimal digits.
#[must_use]
pub fn digest(text: &str) -> String {
    Sha256::digest(text).iter().map(|byte| format!("{byte:02x}")).collect()
}
