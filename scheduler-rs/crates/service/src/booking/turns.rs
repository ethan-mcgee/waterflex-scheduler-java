//! How many bookings are worked on at once.
//!
//! A search takes the engine a few milliseconds. The rest of its time it waits for roads and for the database, so what
//! has to be shared out is these, not the processors. No client gets all of it, so that one that sends many bookings at
//! once does not keep the others waiting.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// The turns of a scheduler.
#[derive(Debug)]
pub(crate) struct Turns {
    /// How many there are at once.
    limit: usize,
    free: Arc<Semaphore>,
    /// What each client may still take of its share.
    shares: Mutex<HashMap<String, Arc<Semaphore>>>,
    waiting: AtomicUsize,
}

/// Lasts until it is dropped.
#[derive(Debug)]
pub(crate) struct Turn {
    _own: OwnedSemaphorePermit,
    _all: OwnedSemaphorePermit,
}

/// Counts somebody who waits, until it is dropped.
struct Waiter<'a>(&'a AtomicUsize);

impl Drop for Waiter<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Turns {
    /// This many turns at once. A client can have three in four of them.
    pub(crate) fn new(limit: usize) -> Self {
        let free = Arc::new(Semaphore::new(limit));
        Self { limit, free, shares: Mutex::default(), waiting: AtomicUsize::new(0) }
    }

    /// Waits for a client's turn. Those of one client come in the order in which they asked.
    pub(crate) async fn enter(&self, client: &str) -> Turn {
        let share = {
            let mut shares = self.shares.lock().expect("no panic with the lock");
            let most = (self.limit * 3).div_ceil(4);
            shares.entry(client.into()).or_insert_with(|| Arc::new(Semaphore::new(most))).clone()
        };
        self.waiting.fetch_add(1, Ordering::Relaxed);
        let _waiter = Waiter(&self.waiting);
        let own = share.acquire_owned().await.expect("never closed");
        Turn { _own: own, _all: self.free.clone().acquire_owned().await.expect("never closed") }
    }

    /// How many bookings are worked on, and how many wait for that.
    pub(crate) fn load(&self) -> (usize, usize) {
        (self.limit - self.free.available_permits(), self.waiting.load(Ordering::Relaxed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::pin::pin;
    use tokio::sync::oneshot;
    use tokio::time::{Duration, timeout};

    #[tokio::test]
    async fn leaves_other_clients_a_turn() {
        let turns = Turns::new(4);
        let mut own = Vec::new();
        for _ in 0..3 {
            own.push(turns.enter("a").await);
        }
        assert_eq!(turns.load(), (3, 0));
        let mut fourth = pin!(turns.enter("a"));
        assert!(timeout(Duration::from_millis(5), &mut fourth).await.is_err());
        assert_eq!(turns.load(), (3, 1));
        let other = turns.enter("b").await;
        assert_eq!(turns.load(), (4, 1));
        // Even with a share left, a client waits when all turns are taken.
        assert!(timeout(Duration::from_millis(5), turns.enter("c")).await.is_err());
        assert_eq!(turns.load(), (4, 1), "nobody waits any more who gave up");
        own.pop();
        let fourth = timeout(Duration::from_secs(5), fourth).await.expect("a turn");
        assert_eq!(turns.load(), (4, 0));
        drop((own, other, fourth));
        assert_eq!(turns.load(), (0, 0));
    }

    #[tokio::test]
    async fn gives_a_single_turn_to_everybody_in_turn() {
        let turns = Arc::new(Turns::new(1));
        let first = turns.enter("a").await;
        let (tell, told) = oneshot::channel();
        let second = turns.clone();
        let second = tokio::spawn(async move {
            let turn = second.enter("b").await;
            tell.send(()).expect("somebody listens");
            turn
        });
        while turns.load() != (1, 1) {
            tokio::task::yield_now().await;
        }
        drop(first);
        timeout(Duration::from_secs(5), told).await.expect("a turn").expect("an answer");
        assert_eq!(turns.load(), (1, 0));
        drop(second.await.expect("the second"));
        assert_eq!(turns.load(), (0, 0));
    }
}
