//! How many calculations run at once, and how long the next one has to wait.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::timeout;

/// The slots that calculations run in.
#[derive(Debug, Clone)]
pub struct Admission {
    slots: usize,
    free: Arc<Semaphore>,
    line: Arc<Mutex<Line>>,
}

/// The calculations that run and those that wait for a slot, in the order in which they came.
#[derive(Debug, Default)]
struct Line {
    came: u64,
    places: Vec<Place>,
}

#[derive(Debug)]
struct Place {
    number: u64,
    /// How long the calculation is expected to run.
    lasts: Duration,
    /// When it is expected to end, once it runs.
    ends: Option<Instant>,
}

/// A place in the line and then a slot. Both are free again when this is dropped.
#[derive(Debug)]
pub struct Slot {
    number: u64,
    line: Arc<Mutex<Line>>,
    permit: Option<OwnedSemaphorePermit>,
}

/// What somebody holds who waits for a calculation. Once it is dropped nobody does, so the calculation is about to end.
#[derive(Debug)]
pub struct Waiter {
    number: u64,
    line: Arc<Mutex<Line>>,
}

impl Admission {
    /// This many slots, at least one.
    #[must_use]
    pub fn new(slots: usize) -> Self {
        let slots = slots.max(1);
        Self { slots, free: Arc::new(Semaphore::new(slots)), line: Arc::default() }
    }

    /// How many slots there are.
    #[must_use]
    pub fn slots(&self) -> usize {
        self.slots
    }

    /// How many calculations run, and how many wait for a slot.
    #[must_use]
    pub fn load(&self) -> (usize, usize) {
        let line = look(&self.line);
        let running = line.places.iter().filter(|place| place.ends.is_some()).count();
        (running, line.places.len() - running)
    }

    /// How long a calculation that comes now is expected to wait for its slot.
    #[must_use]
    pub fn wait(&self) -> Duration {
        let (now, line) = (Instant::now(), look(&self.line));
        let mut slots: Vec<Instant> =
            line.places.iter().filter_map(|place| place.ends).map(|ends| ends.max(now)).collect();
        slots.resize(self.slots.max(slots.len()), now);
        for place in line.places.iter().filter(|place| place.ends.is_none()) {
            // The next in line takes the slot that is free first.
            if let Some(first) = slots.iter_mut().min() {
                *first += place.lasts;
            }
        }
        slots.into_iter().min().map_or(Duration::ZERO, |first| first - now)
    }

    /// Waits for a slot for a calculation that is expected to last this long.
    ///
    /// # Errors
    /// With the expected [wait](Self::wait) when there is no slot within this time.
    pub async fn enter(&self, lasts: Duration, patience: Duration) -> Result<Slot, Duration> {
        // Whoever gives up waiting drops this and is out of the line.
        let mut slot = self.join(lasts);
        if let Ok(Ok(permit)) = timeout(patience, self.free.clone().acquire_owned()).await {
            slot.permit = Some(permit);
            look(&self.line).end(slot.number, Instant::now() + lasts);
            return Ok(slot);
        }
        drop(slot);
        Err(self.wait())
    }

    /// Waits until there is a free slot that nobody waits for. It is not kept.
    pub async fn free(&self) {
        // Slots are given out in the order in which they were asked for.
        drop(self.free.acquire().await);
    }

    fn join(&self, lasts: Duration) -> Slot {
        let mut line = look(&self.line);
        line.came += 1;
        let number = line.came;
        line.places.push(Place { number, lasts, ends: None });
        Slot { number, line: self.line.clone(), permit: None }
    }
}

impl Slot {
    /// For whoever waits for the calculation in this slot, which has to stop when they give up.
    #[must_use]
    pub fn waiter(&self) -> Waiter {
        Waiter { number: self.number, line: self.line.clone() }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        look(&self.line).places.retain(|place| place.number != self.number);
    }
}

impl Drop for Waiter {
    fn drop(&mut self) {
        look(&self.line).end(self.number, Instant::now());
    }
}

impl Line {
    /// Expects a calculation to end then, if it has not ended already.
    fn end(&mut self, number: u64, ends: Instant) {
        if let Some(place) = self.places.iter_mut().find(|place| place.number == number) {
            place.ends = Some(ends);
        }
    }
}

fn look(line: &Mutex<Line>) -> MutexGuard<'_, Line> {
    line.lock().expect("no panic with the lock")
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(60);
    const SHORT: Duration = Duration::from_secs(20);
    const NOW: Duration = Duration::ZERO;

    fn seconds(wait: Duration) -> u64 {
        wait.as_secs_f64().round() as u64
    }

    #[tokio::test]
    async fn gives_out_its_slots_and_tells_how_long_the_next_one_takes() {
        let admission = Admission::new(2);
        assert_eq!(admission.wait(), Duration::ZERO);
        let first = admission.enter(LONG, NOW).await.expect("a slot");
        assert_eq!(admission.wait(), Duration::ZERO);
        let second = admission.enter(SHORT, NOW).await.expect("a slot");
        assert_eq!((seconds(admission.wait()), admission.load()), (20, (2, 0)));
        assert_eq!(admission.enter(LONG, NOW).await.map_err(seconds).err(), Some(20));
        assert_eq!((seconds(admission.wait()), admission.load()), (20, (2, 0)));
        drop(second);
        assert_eq!(admission.wait(), Duration::ZERO);
        let third = admission.enter(LONG, NOW).await.expect("a slot");
        drop((first, third));
        assert_eq!(admission.load(), (0, 0));
    }

    #[tokio::test]
    async fn counts_those_that_wait_already_and_not_those_that_gave_up() {
        let admission = Admission::new(2);
        let running = (admission.enter(LONG, NOW).await, admission.enter(SHORT, NOW).await);
        let waiting = [SHORT, SHORT, LONG].map(|lasts| {
            let admission = admission.clone();
            tokio::spawn(async move { admission.enter(lasts, LONG).await.map(drop) })
        });
        while admission.load() != (2, 3) {
            tokio::task::yield_now().await;
        }
        let [first, second, gone] = waiting;
        gone.abort();
        assert!(gone.await.is_err());
        assert_eq!(admission.load(), (2, 2));
        // The two run one after the other where the short one runs now, so the next one starts beside the long one's end.
        assert_eq!(seconds(admission.wait()), 60);
        drop(running);
        for waiting in [first, second] {
            assert_eq!(waiting.await.expect("no panic"), Ok(()));
        }
        assert_eq!((admission.wait(), admission.load()), (Duration::ZERO, (0, 0)));
    }

    #[tokio::test]
    async fn is_free_only_when_nobody_waits() {
        let admission = Admission::new(1);
        admission.free().await;
        let running = admission.enter(LONG, NOW).await.expect("a slot");
        let next = tokio::spawn({
            let admission = admission.clone();
            async move { admission.enter(LONG, LONG).await }
        });
        while admission.load() != (1, 1) {
            tokio::task::yield_now().await;
        }
        let free = async || timeout(Duration::from_millis(20), admission.free()).await.is_ok();
        assert!(!free().await);
        drop(running);
        let next = next.await.expect("no panic").expect("a slot");
        assert!(!free().await);
        drop(next);
        assert!(free().await);
    }

    #[tokio::test]
    async fn expects_an_end_soon_when_nobody_waits_for_a_calculation() {
        let admission = Admission::new(1);
        let slot = admission.enter(LONG, NOW).await.expect("a slot");
        let waiter = slot.waiter();
        assert_eq!(seconds(admission.wait()), 60);
        drop(waiter);
        assert_eq!((admission.wait(), admission.load()), (Duration::ZERO, (1, 0)));
        assert_eq!(admission.enter(SHORT, NOW).await.map(drop), Err(Duration::ZERO), "it still runs");
        let waiter = slot.waiter();
        drop(slot);
        let next = admission.enter(SHORT, NOW).await.expect("a slot");
        drop(waiter);
        assert_eq!((seconds(admission.wait()), admission.load()), (20, (1, 0)), "that is somebody else's");
        drop(next);
    }
}
