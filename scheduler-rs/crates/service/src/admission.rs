//! How many calculations run at once, and how long the next one has to wait.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// The slots that calculations run in.
#[derive(Debug, Clone)]
pub struct Admission {
    slots: usize,
    free: Arc<Semaphore>,
    load: Arc<Mutex<Load>>,
}

/// The calculations that have a slot and those that wait for one, in their order.
#[derive(Debug, Default)]
struct Load {
    /// When each running one is expected to end.
    running: Vec<Instant>,
    /// How long each waiting one is expected to run.
    waiting: Vec<Duration>,
}

/// A slot, which is free again when this is dropped.
#[derive(Debug)]
pub struct Slot {
    ends: Instant,
    load: Arc<Mutex<Load>>,
    _permit: OwnedSemaphorePermit,
}

impl Admission {
    /// This many slots, at least one.
    #[must_use]
    pub fn new(slots: usize) -> Self {
        let slots = slots.max(1);
        Self { slots, free: Arc::new(Semaphore::new(slots)), load: Arc::default() }
    }

    /// How long a calculation that comes now is expected to wait for its slot.
    #[must_use]
    pub fn wait(&self) -> Duration {
        let (now, load) = (Instant::now(), self.load());
        let mut slots: Vec<Instant> = load.running.iter().map(|ends| (*ends).max(now)).collect();
        slots.resize(self.slots.max(slots.len()), now);
        for lasts in &load.waiting {
            // The next in line takes the slot that is free first.
            if let Some(first) = slots.iter_mut().min() {
                *first += *lasts;
            }
        }
        slots.into_iter().min().map_or(Duration::ZERO, |first| first - now)
    }

    /// Waits for a slot for a calculation that is expected to last this long.
    ///
    /// # Errors
    /// With the expected [wait](Self::wait) when there is no slot within this time.
    pub async fn enter(&self, lasts: Duration, patience: Duration) -> Result<Slot, Duration> {
        self.load().waiting.push(lasts);
        let permit = tokio::time::timeout(patience, self.free.clone().acquire_owned()).await;
        let mut load = self.load();
        // Which of several that last equally long leaves the line makes no difference.
        if let Some(at) = load.waiting.iter().position(|waiting| *waiting == lasts) {
            load.waiting.remove(at);
        }
        if let Ok(Ok(permit)) = permit {
            let ends = Instant::now() + lasts;
            load.running.push(ends);
            Ok(Slot { ends, load: self.load.clone(), _permit: permit })
        } else {
            drop(load);
            Err(self.wait())
        }
    }

    fn load(&self) -> MutexGuard<'_, Load> {
        self.load.lock().expect("no panic with the lock")
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut load) = self.load.lock()
            && let Some(at) = load.running.iter().position(|ends| *ends == self.ends)
        {
            load.running.swap_remove(at);
        }
    }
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
        assert_eq!(seconds(admission.wait()), 20);
        assert_eq!(admission.enter(LONG, NOW).await.map_err(seconds).err(), Some(20));
        assert_eq!(seconds(admission.wait()), 20);
        drop(second);
        assert_eq!(admission.wait(), Duration::ZERO);
        let third = admission.enter(LONG, NOW).await.expect("a slot");
        drop((first, third));
        let load = admission.load();
        assert!(load.running.is_empty() && load.waiting.is_empty());
    }

    #[tokio::test]
    async fn counts_those_that_wait_already() {
        let admission = Admission::new(2);
        let running = (admission.enter(LONG, NOW).await, admission.enter(SHORT, NOW).await);
        let waiting = [SHORT, SHORT].map(|lasts| {
            let admission = admission.clone();
            tokio::spawn(async move { admission.enter(lasts, LONG).await.map(drop) })
        });
        while admission.load().waiting.len() < 2 {
            tokio::task::yield_now().await;
        }
        // The two run one after the other where the short one runs now, so the next one starts beside the long one's end.
        assert_eq!(seconds(admission.wait()), 60);
        drop(running);
        for waiting in waiting {
            assert_eq!(waiting.await.expect("no panic"), Ok(()));
        }
        assert_eq!(admission.wait(), Duration::ZERO);
    }
}
