//! What becomes of offers. The customer chooses one of them, and the slots of the others are free again, or the host gives
//! all of them back.

use crate::answer::{Document, ErrorCode, Problem, Reply};
use crate::context;
use crate::json::{self, Invalid, Node, is_id};
use crate::request::{digest, own_id};
use crate::scheduler::Scheduler;
use crate::store::{Choice, MadeSet, OfferStatus, SetStatus};
use crate::time::Instant;
use serde::Serialize;

/// A request that is about one offer and says no more than its own ID.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChoiceRequest {
    /// The host's ID for the request, a UUID. The same request sent again gets the same answer.
    pub request_id: String,
}

impl ChoiceRequest {
    /// Reads the body of a request.
    ///
    /// # Errors
    /// When the contract does not allow it.
    pub fn read(body: &str) -> Result<Self, Invalid> {
        json::read(body, |node| Ok(Self { request_id: own_id(&node.object("", &["requestId"])?)? }))
    }
}

/// The slot that is held for a customer who has chosen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hold {
    /// Its ID, with which the host confirms it.
    pub hold_id: String,
    /// The offer that was chosen.
    pub offer_id: String,
    /// The first moment when it is no longer held.
    pub expires_at: Instant,
}

impl Document for Hold {
    const STATUS: u16 = 200;

    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["holdId", "offerId", "expiresAt"])?;
        Ok(Self {
            hold_id: object.id("holdId")?,
            offer_id: object.id("offerId")?,
            expires_at: object.required("expiresAt", Node::instant)?,
        })
    }
}

/// Tells that nothing is held any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Released {
    /// Always true.
    pub released: bool,
}

impl Document for Released {
    const STATUS: u16 = 200;

    fn read(node: Node) -> Result<Self, Invalid> {
        let object = node.object("", &["released"])?;
        match object.required("released", Node::boolean)? {
            true => Ok(Self { released: true }),
            false => Err(object.refuse("released must be true")),
        }
    }
}

/// Decides what to do with the offers that this one was made with.
type Judge = fn(&MadeSet, &str, Instant) -> Result<Choice, Problem>;

impl Scheduler {
    /// Keeps the slot of this offer for the customer and gives those of the others back.
    pub async fn select(&self, tenant: &str, offer: &str, body: &str) -> Reply {
        self.choose::<Hold>(tenant, "BOOKING_SELECT", offer, body, chosen).await
    }

    /// Gives the slots of this offer and of all that were made with it back.
    pub async fn give_back(&self, tenant: &str, offer: &str, body: &str) -> Reply {
        self.choose::<Released>(tenant, "BOOKING_RELEASE", offer, body, |_, _, _| Ok(released())).await
    }

    async fn choose<T: Document>(&self, tenant: &str, operation: &str, offer: &str, body: &str, judge: Judge) -> Reply {
        if !is_id(offer) {
            return Problem::new(ErrorCode::InvalidRequest, "Invalid offerId").into();
        }
        let request = match ChoiceRequest::read(body) {
            Ok(request) => request,
            Err(invalid) => return Problem::from(invalid).into(),
        };
        context::request(&request.request_id);
        let own = (request.request_id.as_str(), &*digest(&format!("{offer}\n{}", json::write(&request))));
        let judge = |made: Option<&MadeSet>| {
            let made = made.ok_or_else(|| Problem::new(ErrorCode::NotFound, "Offer not found"))?;
            judge(made, offer, Instant::now())
        };
        match self.store.choose(tenant, operation, own, offer, judge).await {
            Ok(reply) => reply,
            Err(declined) => declined.reply::<T>(),
        }
    }
}

fn released() -> Choice {
    Choice { offer: None, reply: Reply::new(Released::STATUS, &Released { released: true }) }
}

/// The choice of this offer, if its slot is still held. Choosing it again changes nothing.
fn chosen(set: &MadeSet, offer: &str, now: Instant) -> Result<Choice, Problem> {
    let unavailable = |what: &str| Err(Problem::new(ErrorCode::HoldUnavailable, what));
    let Some(own) = set.offers.iter().find(|own| own.id == offer) else {
        return Err(Problem::new(ErrorCode::NotFound, "Offer not found"));
    };
    if set.expires_at <= now {
        return unavailable("The hold expired");
    }
    if (set.status, own.status) != (SetStatus::Selected, OfferStatus::Selected) {
        if set.status != SetStatus::Active {
            return unavailable(&format!("The offer set is {}", set.status.name().to_lowercase()));
        }
        if own.status != OfferStatus::Held {
            return unavailable(&format!("The hold is {}", own.status.name().to_lowercase()));
        }
        if !own.placed {
            return unavailable("The hold no longer stands");
        }
    }
    let hold = Hold { hold_id: own.hold.clone(), offer_id: own.id.clone(), expires_at: set.expires_at };
    Ok(Choice { offer: Some(own.id.clone()), reply: Reply::new(Hold::STATUS, &hold) })
}
