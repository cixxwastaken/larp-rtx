//! What rays went without, for the log's line ([`line`]).
//!
//! On the console a dispatch traces the structure it names and an instance has the bottom
//! level it names. Where the layer gives less, it is counted here, and 0 is expected. Rays
//! that the title itself sends ahead of its first build are no loss: they find nothing on the
//! console either, and are counted apart.
//!
//! The idea of these counts is Bedrock's (GPL-3.0-or-later, `crates/larp-gpu/src/rt/missed.rs`).

use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

/// Structure views of the dispatches that trace.
pub(super) const TRACED: usize = 0;
/// Of them, those recorded before a build there was known ([`super::fresh`]), and of those the
/// ones the title put ahead of its first build.
pub(super) const AHEAD: usize = 1;
pub(super) const EARLY: usize = 2;
/// Structure views given the layer's empty top level in place of the title's.
pub(super) const EMPTY: usize = 3;
/// Dispatches that trace, dropped.
pub(super) const DROPPED: usize = 4;
/// Dispatches that walk the console's structures in title memory, which nothing builds.
pub(super) const WALKS: usize = 5;
/// Blocks begun with an empty top level.
pub(super) const FRESH: usize = 6;
/// Bottom levels a top level found only as its list was submitted ([`super::late`]).
pub(super) const LATE: usize = 7;
/// Bottom levels refused and kept to be made later ([`super::owed`]), and those made since.
pub(super) const PUT_OFF: usize = 8;
pub(super) const AGAIN: usize = 9;
/// Those refused that cannot be made later: a top level, or one from memory a program can write.
pub(super) const NOT_KEPT: usize = 10;
/// Refits of what was not there, built in full on scratch of the layer's.
pub(super) const WHOLE: usize = 11;
const COUNTS: usize = 12;

static TOTAL: [AtomicU64; COUNTS] = [const { AtomicU64::new(0) }; COUNTS];

#[inline]
pub(super) fn count(what: usize, n: u64) {
    TOTAL[what].fetch_add(n, Relaxed);
}

/// `what`, since the start.
pub(super) fn total(what: usize) -> u64 {
    TOTAL[what].load(Relaxed)
}

/// Instances [`super::INSTANCES`] found no bottom level for, as the card has counted them (it
/// wraps).
pub(super) fn instances(ready: &super::Ready) -> u32 {
    // SAFETY: a dword of the counts buffer's mapping, kept for the process's life.
    unsafe { std::ptr::read_volatile((ready.counts_data as *const u32).add(larp_shader::emit::sites::RT_COUNTS as usize)) }
}

/// The log's line, since the start. Nothing is said where no ray was sent.
pub(crate) fn line() {
    let Some(ready) = super::made() else { return };
    if super::off() || total(TRACED) == 0 {
        return;
    }
    let (refused, causes) = super::why::line();
    tracing::info!(
        "rays since the start: {} structures traced, {} of them recorded before their build was known ({} sent by the \
         game ahead of any build), {} blocks begun empty, {} bottom levels found at the submission, {} refits of \
         nothing built in full; expected 0: {} given an empty structure, {} dispatches dropped, {} walks of structures nothing builds, {} instances without a bottom \
         level, {} builds or copies given up [{}], {} builds put off ({} of them made since), {} that could not be",
        total(TRACED),
        total(AHEAD),
        total(EARLY),
        total(FRESH),
        total(LATE),
        total(WHOLE),
        total(EMPTY),
        total(DROPPED),
        total(WALKS),
        instances(ready),
        refused,
        causes,
        total(PUT_OFF),
        total(AGAIN),
        total(NOT_KEPT),
    );
}
