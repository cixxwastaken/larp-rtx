//! Whether the game's window is in front, checked while a collecting
//! session runs, so time spent in other windows stays out of the report.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread::JoinHandle;
use std::time::Duration;

pub(crate) struct Foreground {
    stop: Sender<()>,
    thread: JoinHandle<()>,
    away: Arc<AtomicU32>,
    ever_in_front: Arc<AtomicBool>,
}

/// Calls `in_front` now and every `every` until [`Foreground::finish`].
/// `Some(false)` counts one sample away; `None` (the check failed) counts
/// neither way.
pub(crate) fn spawn(
    every: Duration,
    mut in_front: impl FnMut() -> Option<bool> + Send + 'static,
) -> Foreground {
    let (stop, stopped) = mpsc::channel::<()>();
    let away = Arc::new(AtomicU32::new(0));
    let ever_in_front = Arc::new(AtomicBool::new(false));
    let (a, e) = (away.clone(), ever_in_front.clone());
    let thread = std::thread::spawn(move || {
        loop {
            match in_front() {
                Some(true) => e.store(true, Relaxed),
                Some(false) => {
                    a.fetch_add(1, Relaxed);
                }
                None => {}
            }
            match stopped.recv_timeout(every) {
                Err(RecvTimeoutError::Timeout) => continue,
                _ => return,
            }
        }
    });
    Foreground {
        stop,
        thread,
        away,
        ever_in_front,
    }
}

impl Foreground {
    /// Samples away since the last take (one sample is one second on
    /// Windows).
    pub(crate) fn take_away_seconds(&self) -> u32 {
        self.away.swap(0, Relaxed)
    }

    /// Stops at once; true if the game's window was ever seen in front.
    pub(crate) fn finish(self) -> bool {
        let _ = self.stop.send(());
        let _ = self.thread.join();
        self.ever_in_front.load(Relaxed)
    }
}

/// How often the game's window is checked: one sample is one second.
#[cfg(windows)]
const EVERY: Duration = Duration::from_secs(1);

/// A check of whether the window in front belongs to process `pid`.
/// `None` where it cannot be made.
#[cfg(windows)]
pub(crate) fn for_process(pid: u32) -> Option<Foreground> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    if pid == 0 {
        return None;
    }
    Some(spawn(EVERY, move || {
        // SAFETY: no arguments; a null window means none is in front (the
        // desktop is locked or switching), which counts neither way.
        let window = unsafe { GetForegroundWindow() };
        if window.is_invalid() {
            return None;
        }
        let mut owner = 0u32;
        // SAFETY: a window handle just returned and an out-pointer to a local.
        if unsafe { GetWindowThreadProcessId(window, Some(&mut owner)) } == 0 {
            return None;
        }
        Some(owner == pid)
    }))
}

#[cfg(not(windows))]
pub(crate) fn for_process(_pid: u32) -> Option<Foreground> {
    None
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use std::sync::atomic::AtomicUsize;
    use std::time::Instant;

    use super::*;

    /// A sampler answering `script` in order, then `None`; returns once
    /// the whole script has been read.
    fn scripted(script: &[Option<bool>]) -> Foreground {
        let left = Arc::new(Mutex::new(script.iter().copied().collect::<VecDeque<_>>()));
        let read = Arc::new(AtomicUsize::new(0));
        let (l, r) = (left.clone(), read.clone());
        let foreground = spawn(Duration::from_millis(1), move || {
            let next = l.lock().unwrap().pop_front().flatten();
            r.fetch_add(1, Relaxed);
            next
        });
        let start = Instant::now();
        while read.load(Relaxed) <= script.len() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(1));
        }
        foreground
    }

    #[test]
    fn counts_seconds_away_and_resets_on_take() {
        let foreground = scripted(&[Some(true), Some(false), Some(false)]);
        assert_eq!(foreground.take_away_seconds(), 2);
        assert_eq!(foreground.take_away_seconds(), 0);
        assert!(foreground.finish());
    }

    #[test]
    fn a_failed_check_counts_neither_way() {
        let foreground = scripted(&[None, None]);
        assert_eq!(foreground.take_away_seconds(), 0);
        assert!(!foreground.finish());
    }

    #[test]
    fn finish_reports_whether_the_game_was_ever_in_front() {
        let foreground = scripted(&[Some(false), Some(true)]);
        assert!(foreground.finish());
        assert!(!scripted(&[Some(false)]).finish());
    }
}
