//! Peak video memory of the game's process, sampled while a collecting
//! session runs.

use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread::JoinHandle;
use std::time::Duration;

/// How often the game's video memory is read.
#[cfg(windows)]
const EVERY: Duration = Duration::from_secs(10);

pub(crate) struct Sampler {
    stop: Sender<()>,
    thread: JoinHandle<Option<u64>>,
}

/// Calls `read` now and every `every` until [`Sampler::finish`], keeping
/// the highest value it returns.
pub(crate) fn spawn(
    every: Duration,
    mut read: impl FnMut() -> Option<u64> + Send + 'static,
) -> Sampler {
    let (stop, stopped) = mpsc::channel::<()>();
    let thread = std::thread::spawn(move || {
        let mut peak = None;
        loop {
            if let Some(value) = read() {
                peak = Some(peak.map_or(value, |p: u64| p.max(value)));
            }
            match stopped.recv_timeout(every) {
                Err(RecvTimeoutError::Timeout) => continue,
                _ => return peak,
            }
        }
    });
    Sampler { stop, thread }
}

impl Sampler {
    /// Stops at once and returns the highest reading in bytes, if any.
    pub(crate) fn finish(self) -> Option<u64> {
        let _ = self.stop.send(());
        self.thread.join().ok().flatten()
    }
}

/// A sampler of the dedicated video memory in use by process `pid`, from
/// Windows' `GPU Process Memory` counters. `None` where they cannot be read.
#[cfg(windows)]
pub(crate) fn for_process(pid: u32) -> Option<Sampler> {
    // Opened on the sampler's thread: the first collection is slow, and the
    // game has no counter instance until it starts using the card.
    let mut query: Option<Option<pdh::Query>> = None;
    Some(spawn(EVERY, move || {
        query
            .get_or_insert_with(pdh::Query::open)
            .as_ref()?
            .read(pid)
    }))
}

#[cfg(not(windows))]
pub(crate) fn for_process(_pid: u32) -> Option<Sampler> {
    None
}

#[cfg(windows)]
mod pdh {
    use windows::Win32::System::Performance::{
        PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_LARGE,
        PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA, PdhAddEnglishCounterW, PdhCloseQuery,
        PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW,
    };
    use windows::core::{PCWSTR, w};

    pub(super) struct Query {
        query: PDH_HQUERY,
        counter: PDH_HCOUNTER,
    }

    // SAFETY: PDH handles may be used from any thread; the query moves to
    // the sampler's thread and is used there alone.
    unsafe impl Send for Query {}

    impl Query {
        pub(super) fn open() -> Option<Self> {
            let mut query = PDH_HQUERY::default();
            // SAFETY: out-pointers to locals; a null data source is the live system.
            if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
                return None;
            }
            let mut counter = PDH_HCOUNTER::default();
            // SAFETY: the query is open; the path is a static wide string.
            let added = unsafe {
                PdhAddEnglishCounterW(
                    query,
                    w!("\\GPU Process Memory(*)\\Dedicated Usage"),
                    0,
                    &mut counter,
                )
            };
            if added != 0 {
                // SAFETY: closing the query just opened.
                unsafe { PdhCloseQuery(query) };
                return None;
            }
            Some(Self { query, counter })
        }

        /// The process's dedicated usage in bytes, summed over its adapters.
        pub(super) fn read(&self, pid: u32) -> Option<u64> {
            // SAFETY: the query is open for the life of `self`.
            if unsafe { PdhCollectQueryData(self.query) } != 0 {
                return None;
            }
            let (mut size, mut count) = (0u32, 0u32);
            // SAFETY: a size query passes no buffer.
            let status = unsafe {
                PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_LARGE,
                    &mut size,
                    &mut count,
                    None,
                )
            };
            if status != PDH_MORE_DATA || size == 0 {
                return None;
            }
            let item = std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
            let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
            let items = buffer.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
            // SAFETY: the buffer holds `size` bytes, aligned for the items.
            let status = unsafe {
                PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_LARGE,
                    &mut size,
                    &mut count,
                    Some(items),
                )
            };
            if status != 0 || (count as usize) * item > buffer.len() * 8 {
                return None;
            }
            let prefix = format!("pid_{pid}_");
            let mut total = 0u64;
            let mut found = false;
            for i in 0..count as usize {
                // SAFETY: PDH wrote `count` items, and their names into the same buffer.
                let entry = unsafe { &*items.add(i) };
                if entry.szName.is_null() {
                    continue;
                }
                // SAFETY: a non-null name PDH wrote, NUL-terminated.
                let name = unsafe { entry.szName.to_string() }.unwrap_or_default();
                let valid = matches!(
                    entry.FmtValue.CStatus,
                    PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA
                );
                if valid && name.starts_with(&prefix) {
                    // SAFETY: PDH_FMT_LARGE fills the large value.
                    let value = unsafe { entry.FmtValue.Anonymous.largeValue };
                    total = total.saturating_add(u64::try_from(value).unwrap_or(0));
                    found = true;
                }
            }
            found.then_some(total)
        }
    }

    impl Drop for Query {
        fn drop(&mut self) {
            // SAFETY: the query is open and closed once, here.
            unsafe { PdhCloseQuery(self.query) };
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    use super::*;

    #[test]
    fn keeps_the_highest_reading() {
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let readings = [Some(100), None, Some(300), Some(200), None];
        let sampler = spawn(Duration::from_millis(1), move || {
            let i = seen.fetch_add(1, Ordering::SeqCst);
            readings.get(i).copied().flatten()
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        while calls.load(Ordering::SeqCst) < 5 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(sampler.finish(), Some(300));
    }

    #[test]
    fn no_readings_is_none() {
        let sampler = spawn(Duration::from_millis(1), || None);
        std::thread::sleep(Duration::from_millis(10));
        assert_eq!(sampler.finish(), None);
    }

    #[cfg(windows)]
    #[test]
    fn for_process_starts_before_the_game_uses_the_card() {
        // At launch the game has no GPU counter instance yet.
        let sampler = for_process(0xFFFF_FFF0).expect("a sampler even before the first reading");
        assert_eq!(sampler.finish(), None);
    }

    #[test]
    fn finish_does_not_wait_out_the_interval() {
        let sampler = spawn(Duration::from_secs(60), || Some(1));
        let started = Instant::now();
        sampler.finish();
        assert!(started.elapsed() < Duration::from_secs(1));
    }
}
