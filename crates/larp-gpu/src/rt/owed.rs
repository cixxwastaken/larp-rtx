//! Bottom levels refused for want of room, made once there is some.
//!
//! A build takes memory of the layer's: a range for the structure, scratch, what
//! its inputs are decoded into. Where none can be had the build is left out, and
//! the title, which asks once for the structure of a streamed resource, would go
//! without the object for as long as that is loaded. So the build is kept as it
//! was prepared, with the copies it reads ([`Refused`]), and recorded again ahead
//! of the title's own of a later frame ([`again`]): two frames on, then four, up to
//! [`LONGEST`], until it is recorded, the title builds something else there, or it
//! gives the memory back.
//!
//! The title does not leave a structure where it built it: it compacts it two or
//! three frames later into another place, and gives the first back. A copy of what
//! was not made yet has nothing to read, so it is made then, where the copy goes
//! ([`copied`]), and kept for that place if there is still no room.
//!
//! Only where what it reads is by then what it was: buffers of streamed memory no
//! program writes (`crate::pieces`), final from the place to the release. The title
//! asks for the others again of itself: a top level each frame, a bottom level it
//! refits at its next refit, which is made a full build where there is nothing to
//! refit.
//!
//! Adapted from Bedrock (GPL-3.0-or-later, `crates/larp-gpu/src/rt/owed.rs`).

use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard};

use super::{Job, Placement, Ready, Versions, map_read, missed};
use crate::shadow::Shadow;

/// Frames until the first try, and between two at most.
const FIRST: u64 = 2;
const LONGEST: u64 = 64;
/// How many are kept.
const MOST: usize = 1024;

/// A host copy a build reads, with the title's range of it.
pub(super) type Input = (Arc<Shadow>, u64, u64);

/// A build that was not recorded, and what it reads.
pub(super) struct Refused {
    pub(super) job: Job,
    pub(super) inputs: Vec<Input>,
}

struct Kept {
    refused: Refused,
    /// Where the bytes of each input came from ([`source`]).
    sources: Vec<u64>,
    rehydrate: bool,
}
// SAFETY: D3D12 objects are free-threaded.
unsafe impl Send for Kept {}

struct Owed<T> {
    dest: u64,
    /// The next build's number as the title asked ([`super::NEXT_BUILD`]).
    since: u64,
    due: u64,
    wait: u64,
    what: T,
}

/// What came of one that was due.
enum Tried<T> {
    /// It is made, or is not to be made any more.
    Settled,
    /// It is for another time.
    Later(Owed<T>),
    /// It was refused again.
    NoRoom(Owed<T>),
}

struct List<T> {
    any: AtomicBool,
    all: Mutex<Vec<Owed<T>>>,
}

impl<T> List<T> {
    const fn new() -> Self {
        List { any: AtomicBool::new(false), all: Mutex::new(Vec::new()) }
    }

    fn all(&self) -> MutexGuard<'_, Vec<Owed<T>>> {
        self.all.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Puts `one` in, in place of an older one there. What is not kept comes back.
    fn put(&self, one: Owed<T>) -> Option<Owed<T>> {
        let mut all = self.all();
        self.any.store(true, Relaxed);
        if let Some(there) = all.iter_mut().find(|o| o.dest == one.dest) {
            // (the title can have asked again while the older was out to be tried)
            return Some(if there.since > one.since { one } else { std::mem::replace(there, one) });
        }
        if all.len() == MOST {
            return Some(one);
        }
        all.push(one);
        None
    }

    /// No lock while there is none, as always but after a refusal.
    fn take(&self, mut which: impl FnMut(&Owed<T>) -> bool) -> Vec<Owed<T>> {
        if !self.any.load(Relaxed) {
            return Vec::new();
        }
        let mut all = self.all();
        let taken = all.extract_if(.., |o| which(o)).collect();
        self.any.store(!all.is_empty(), Relaxed);
        taken
    }

    /// Tries those due at `now` in turn, with no lock held, up to the first there is no room for:
    /// each try asks the driver for memory, and hundreds can be due at once. The others wait twice
    /// as long as well, and go ahead of it the next time.
    fn try_due(&self, now: u64, mut one: impl FnMut(Owed<T>) -> Tried<T>) {
        let mut due = self.take(|o| o.due <= now).into_iter();
        while let Some(next) = due.next() {
            match one(next) {
                Tried::Settled => {}
                Tried::Later(o) => drop(self.put(Owed { due: now + o.wait, ..o })),
                Tried::NoRoom(refused) => {
                    for o in due.chain([refused]) {
                        let wait = (o.wait * 2).min(LONGEST);
                        drop(self.put(Owed { due: now + wait, wait, ..o }));
                    }
                    return;
                }
            }
        }
    }
}

impl Kept {
    /// Whether what it reads is still what the title asked it to be built from.
    fn reads_the_same(&self) -> bool {
        self.refused.inputs.iter().zip(&self.sources).all(|(input, &from)| source(input) == Some(from))
    }
}

impl Refused {
    /// Records it on the title's list `list` now, from the start. It comes back where it is refused
    /// once more. From the title's thread, with no lock of the layer held.
    pub(super) fn recorded(self, ready: &Ready, list: usize, rehydrate: bool) -> Option<Refused> {
        let Refused { mut job, inputs } = self;
        job.copies = 0..inputs.len();
        super::COPIES.with(|c| *c.borrow_mut() = inputs);
        super::record(ready, list, vec![job], rehydrate).pop()
    }
}

static OWED: List<Kept> = List::new();

/// Where the bytes of the streamed buffer behind `input` came from; `None` for other memory, or a
/// buffer some program writes.
fn source((_, at, len): &Input) -> Option<u64> {
    crate::pieces::readable_unwritten(*at, *len, crate::pieces::Reader::Header).filter(|system| system != at)
}

/// Keeps those of `refused` to be made later, which the title asked for as [`super::NEXT_BUILD`]
/// was `since`. In memory of the layer's alone: the title's scratch was for its own call, and by
/// the time the list of a later one runs, the range it had for the structure in its arena can be
/// another's. (It reads no size of this build either.)
pub(super) fn keep(refused: Vec<Refused>, rehydrate: bool, since: u64) {
    if refused.is_empty() || !super::fresh::on() {
        return;
    }
    let due = crate::frame::current() + FIRST;
    for mut refused in refused {
        let sources = refused.inputs.iter().map(source).collect::<Option<_>>().filter(|_| !refused.job.top);
        let Some(sources) = sources else {
            missed::count(missed::NOT_KEPT, 1);
            continue;
        };
        let job = &mut refused.job;
        (job.placement, job.scratch) = (Placement::Slab, None);
        job.posts.clear();
        let dest = job.dest;
        missed::count(missed::PUT_OFF, 1);
        let one = Owed { dest, since, due, wait: FIRST, what: Kept { refused, sources, rehydrate } };
        drop(OWED.put(one));
    }
}

/// What the title has put at the address since: something submitted, or something recorded on a
/// list that may yet be let go of.
#[derive(Debug, PartialEq)]
enum Since {
    Nothing,
    Recorded,
    Submitted,
}

fn put_there<T>(there: Option<&Versions<T>>, since: u64) -> Since {
    match there {
        Some(v) if v.submitted.as_ref().is_some_and(|g| g.build >= since) => Since::Submitted,
        Some(v) if v.pending.iter().any(|g| g.build >= since) => Since::Recorded,
        _ => Since::Nothing,
    }
}

/// Records those that are due on the title's list `list`, ahead of the builds it asks for now.
/// From the title's thread, with no lock of the layer held.
pub(super) fn again(ready: &Ready, list: usize) {
    OWED.try_due(crate::frame::current(), |owed| {
        let there = put_there(map_read().as_ref().and_then(|m| m.get(&owed.dest)), owed.since);
        if there == Since::Submitted || !owed.what.reads_the_same() {
            return Tried::Settled;
        }
        if there == Since::Recorded {
            return Tried::Later(owed);
        }
        let Owed { dest, since, due, wait, what: Kept { refused, sources, rehydrate } } = owed;
        match refused.recorded(ready, list, rehydrate) {
            None => {
                missed::count(missed::AGAIN, 1);
                Tried::Settled
            }
            Some(refused) => Tried::NoRoom(Owed { dest, since, due, wait, what: Kept { refused, sources, rehydrate } }),
        }
    });
}

/// The title copies the structure at `source` to `dest` on its list `list`. Where the one it asked
/// for at `source` is still to be made, it is made at `dest` now: whether it was (else it is kept for
/// that place). `None`: there is none to be made, or another stands at `source` by now, and the copy
/// is of that. From the title's thread, with no lock of the layer held.
pub(super) fn copied(ready: &Ready, list: usize, source: u64, dest: u64) -> Option<bool> {
    let owed = OWED.take(|o| o.dest == source).pop()?;
    let there = put_there(map_read().as_ref().and_then(|m| m.get(&source)), owed.since);
    if there != Since::Nothing {
        if there == Since::Recorded {
            drop(OWED.put(owed));
        }
        return None;
    }
    if !owed.what.reads_the_same() {
        return None;
    }
    let since = super::NEXT_BUILD.load(Relaxed);
    let Kept { mut refused, sources, rehydrate } = owed.what;
    refused.job.dest = dest;
    let Some(refused) = refused.recorded(ready, list, rehydrate) else {
        missed::count(missed::AGAIN, 1);
        return Some(true);
    };
    let due = crate::frame::current() + FIRST;
    drop(OWED.put(Owed { dest, since, due, wait: FIRST, what: Kept { refused, sources, rehydrate } }));
    Some(false)
}

/// The title gives back the memory `[at, at + len)`: what was to be built there is not.
pub(super) fn given_back(at: u64, len: u64) {
    let gone = OWED.take(|o| o.dest.wrapping_sub(at) < len);
    if !gone.is_empty() {
        crate::host::retire(gone);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owed(dest: u64, due: u64) -> Owed<u32> {
        Owed { dest, since: 0, due, wait: FIRST, what: dest as u32 }
    }

    fn dests(mut taken: Vec<Owed<u32>>) -> Vec<u64> {
        taken.sort_by_key(|o| o.dest);
        taken.iter().map(|o| o.dest).collect()
    }

    #[test]
    fn each_is_due_once_and_none_whose_memory_was_given_back() {
        let list = List::new();
        assert!(list.take(|_| true).is_empty());
        for (dest, due) in [(0x100, 3), (0x200, 3), (0x300, 9), (0x400, 3)] {
            assert!(list.put(owed(dest, due)).is_none());
        }
        assert!(list.take(|o| o.due <= 2).is_empty());
        // The title gives back [0x180, 0x280), and asks for another at 0x400.
        let given_back = |o: &Owed<u32>| o.dest.wrapping_sub(0x180) < 0x100;
        assert_eq!(dests(list.take(given_back)), [0x200]);
        assert_eq!(list.put(owed(0x400, 4)).map(|o| o.due), Some(3), "in place of the older");
        assert_eq!(dests(list.take(|o| o.due <= 4)), [0x100, 0x400]);
        assert_eq!(dests(list.take(|_| true)), [0x300]);
        assert!(!list.any.load(Relaxed), "no lock is taken again until another is refused");
    }

    /// Without memory for one there is none for hundreds: a call asks once, not for each.
    #[test]
    fn the_first_there_is_no_room_for_ends_the_tries_of_a_call() {
        let list = List::new();
        for dest in 1..=5 {
            assert!(list.put(owed(dest, 3)).is_none());
        }
        assert!(list.put(owed(6, 50)).is_none());
        let mut tried = Vec::new();
        list.try_due(3, |o| {
            tried.push(o.dest);
            match o.dest {
                1 => Tried::Settled,
                2 => Tried::Later(o),
                _ => Tried::NoRoom(o),
            }
        });
        assert_eq!(tried, [1, 2, 3]);
        let left = |list: &List<u32>| list.all().iter().map(|o| (o.dest, o.due, o.wait)).collect::<Vec<_>>();
        assert_eq!(left(&list), [(6, 50, 2), (2, 5, 2), (4, 7, 4), (5, 7, 4), (3, 7, 4)], "it goes last the next time");
        let mut now = 3;
        for _ in 0..8 {
            now += LONGEST;
            let mut tries = 0;
            list.try_due(now, |o| {
                tries += 1;
                Tried::NoRoom(o)
            });
            assert_eq!(tries, 1);
        }
        assert!(left(&list).iter().all(|&(_, due, wait)| (due, wait) == (now + LONGEST, LONGEST)));
        list.try_due(now + LONGEST, |_| Tried::Settled);
        assert!(left(&list).is_empty() && !list.any.load(Relaxed));
    }

    /// One goes back in behind what the title asked for there in the meantime.
    #[test]
    fn a_newer_one_is_not_replaced_by_the_older() {
        let list = List::new();
        let asked = |since| Owed { since, ..owed(0x100, 3) };
        assert!(list.put(asked(7)).is_none());
        list.try_due(3, |older| {
            assert!(list.put(asked(9)).is_none());
            Tried::NoRoom(older)
        });
        assert_eq!(list.all().iter().map(|o| (o.since, o.due)).collect::<Vec<_>>(), [(9, 3)]);
        assert_eq!(list.put(asked(9)).map(|o| o.since), Some(9), "the later of one call");
    }

    #[test]
    fn a_full_list_gives_back_what_it_does_not_keep() {
        let list = List::new();
        for i in 0..MOST as u64 {
            assert!(list.put(owed(i, 0)).is_none());
        }
        assert_eq!(list.put(owed(9_999, 0)).map(|o| o.dest), Some(9_999));
        assert_eq!(list.take(|_| true).len(), MOST);
    }

    /// It is made again unless the title has built there since: once that is submitted it is
    /// done, and while it is only recorded its list may still be let go of.
    #[test]
    fn the_titles_own_build_takes_its_place_once_submitted() {
        assert_eq!(put_there::<u32>(None, 5), Since::Nothing);
        let mut v = Versions::<u32>::new();
        let before = v.record_on(1, false, 1);
        v.submit(&before, false).unwrap();
        let since = before.build + 1;
        assert_eq!(put_there(Some(&v), since), Since::Nothing, "what stood there as it was refused");
        let other = v.record_on(2, false, 2);
        assert_eq!(put_there(Some(&v), since), Since::Recorded);
        v.take_pending(&other).unwrap();
        assert_eq!(put_there(Some(&v), since), Since::Nothing, "that list was let go of");
        let other = v.record_on(3, false, 2);
        v.submit(&other, false).unwrap();
        assert_eq!(put_there(Some(&v), since), Since::Submitted);
    }
}
