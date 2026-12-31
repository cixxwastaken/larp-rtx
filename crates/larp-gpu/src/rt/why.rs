//! Why builds and copies of structures were given up, for the log: how many by cause in
//! [`super::missed::line`], and what the first few of each cause between two of those lines were.
//!
//! An object whose bottom level is given up is in no ray's way until the title builds it again,
//! so each is a loss and none is expected. Nothing is done here while none is.

use std::sync::Mutex;

/// Of one cause, those told in full between two lines of the log. (An object can be refused in
/// every frame.)
const TOLD: u32 = 3;

struct Cause {
    why: &'static str,
    count: u64,
    told: u32,
    /// The structure told of last: the same one again says nothing new.
    last: u64,
}

struct Causes(Vec<Cause>);

impl Causes {
    /// Counts one; whether to tell of it in full.
    fn add(&mut self, why: &'static str, dest: u64) -> bool {
        let k = self.0.iter().position(|c| c.why == why).unwrap_or_else(|| {
            self.0.push(Cause { why, count: 0, told: 0, last: 0 });
            self.0.len() - 1
        });
        let cause = &mut self.0[k];
        cause.count += 1;
        if cause.told >= TOLD || cause.last == dest {
            return false;
        }
        cause.told += 1;
        cause.last = dest;
        true
    }

    /// How many since the start, and of which causes. The next few are told in full again.
    fn line(&mut self) -> (u64, String) {
        let mut by_cause = String::new();
        for cause in &mut self.0 {
            cause.told = 0;
            let comma = if by_cause.is_empty() { "" } else { ", " };
            by_cause += &format!("{comma}{} {}", cause.count, cause.why);
        }
        (self.0.iter().map(|c| c.count).sum(), by_cause)
    }
}

static CAUSES: Mutex<Causes> = Mutex::new(Causes(Vec::new()));

/// The build or copy to the title's address `dest` was given up because `why`; `about` says what
/// it was, if it is told of.
pub(super) fn gave_up(why: &'static str, dest: u64, about: impl FnOnce() -> String) {
    // (`about` can look at the title's buffers: not under the lock)
    if CAUSES.lock().unwrap_or_else(|e| e.into_inner()).add(why, dest) {
        tracing::info!("ray tracing: a structure at {dest:#x} was given up: {why}; {}", about());
    }
}

/// See [`Causes::line`].
pub(super) fn line() -> (u64, String) {
    CAUSES.lock().unwrap_or_else(|e| e.into_inner()).line()
}

#[test]
fn every_one_is_counted_and_a_few_are_told_in_full() {
    let mut causes = Causes(Vec::new());
    assert_eq!(causes.line(), (0, String::new()));
    // One object in every frame is told of once, others of the cause up to the limit.
    let told: Vec<_> = [7, 7, 7, 8, 9, 10, 7].into_iter().filter(|&at| causes.add("no copy", at)).collect();
    assert_eq!(told, [7, 8, 9]);
    assert!(causes.add("no room", 7), "each cause has its own few");
    assert_eq!(causes.line(), (8, "7 no copy, 1 no room".to_owned()));
    // After a line there are a few more, though not of the one told of last.
    assert!(!causes.add("no copy", 9));
    assert!(causes.add("no copy", 7));
    assert_eq!(causes.line(), (10, "9 no copy, 1 no room".to_owned()));
}
