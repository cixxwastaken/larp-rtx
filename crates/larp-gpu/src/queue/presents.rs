//! Presents that wait their turn.
//!
//! The title posts its present on a queue, behind the frame's submissions, and
//! on the console it waits there with them while the queue stands at a wait.
//! Here a present is made in the title's call when its queue holds nothing,
//! which is as good as always. When the queue does hold something the present
//! goes behind it ([`Held::Present`]) with all it goes by, and the title's
//! call is over, as on the console. Once the queue comes to it the thread
//! here makes it ([`make_presents`]), and the queue goes on behind it.
//!
//! The title's own thread is not kept in its call for that: what the queue
//! stands at may be met by work the same thread gives later, and then neither
//! would move again.
//!
//! The thread is one of its own because a queue comes to its present in a
//! pass over the queues ([`drain_held`]), which any thread may be making (the
//! title's, the one that looks after a landing, the one that watches memory
//! values), with the queues locked. A present takes as long as the card and
//! the screen let it and asks for locks of the host's. This thread holds no
//! lock of the queues' while it makes one, and no pass ever waits for it.
//! The swap chain takes presents from any thread, one at a time, which the
//! host's presenter lock sees to.
//!
//! Adapted from Bedrock (GPL-3.0-or-later, `crates/larp-gpu/src/queue/presents.rs`),
//! with the pacing gate of the heap flip carried along ([`HeldPresent`]).

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Once, OnceLock};
use std::time::{Duration, Instant};

use super::{
    FRAMES, Held, ON_PRESENT, Plane, RECHECK, Releaser, WAITING, any_waiting, drain_held, held_report, lock, queue, release,
    release_held, releasing,
};
use crate::object::This;
use crate::resource::HostTexture;

// For the log's line ([`line`]), all since the start.
/// Presents called while their queue held something, those of them not made
/// yet, and the longest from the call to the present, in microseconds.
static BEHIND: AtomicU64 = AtomicU64::new(0);
static NOT_MADE: AtomicU64 = AtomicU64::new(0);
static LONGEST_US: AtomicU64 = AtomicU64::new(0);
/// Waits that were met and then taken off their queue, those met before the
/// queue came to them too (this does not say how often one stood).
pub(super) static WAITS_MET: AtomicU64 = AtomicU64::new(0);
/// Waits taken off a queue unmet, and the submissions that ran behind them.
/// Only the trial does that ([`force`]).
static WAITS_PASSED: AtomicU64 = AtomicU64::new(0);
static RAN_UNMET: AtomicU64 = AtomicU64::new(0);

/// What a present shows: the host sides of its planes.
pub(super) struct Picture {
    frame: u64,
    base: Arc<HostTexture>,
    /// The other planes, laid over the base in order.
    over: Vec<Arc<HostTexture>>,
    /// Diagnostics ([`super::blinks`]): the base's title resource, and the draws.
    #[cfg(feature = "diagnostics")]
    of: (usize, u64),
}

impl Picture {
    /// The picture of `planes`, none if there is nothing to show. `draws`:
    /// those run on the host so far, for the diagnostics.
    pub(super) fn of(planes: &[Plane], frame: u64, draws: u64) -> Option<Picture> {
        #[cfg(not(feature = "diagnostics"))]
        let _ = draws;
        // Under HDR10 with two planes (Series S), `frame_end` passes the sRGB HUD
        // plane first and the HDR10 scene plane (DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020 = 12)
        // second. The HDR10 scene is the base and the HUD blends over it.
        const HDR10_COLOUR_SPACE: u32 = 12;
        let shows = |p: &Plane| p.count > 0 && !p.resources.is_null();
        let base = planes.iter().position(|p| p.colour_space == HDR10_COLOUR_SPACE && shows(p)).unwrap_or(0);
        let plane = planes.get(base).filter(|p| shows(p))?;
        // SAFETY: the plane lists `count` resources.
        let resource = unsafe { *plane.resources };
        let (texture, _) = crate::resource::host_side(resource)?;
        #[cfg(feature = "diagnostics")]
        if crate::capture::listed(frame) {
            tracing::debug!(frame, resource = ?resource, layouts = ?texture.layouts(), "present: a captured frame's picture");
        }
        // The remaining planes, laid over the base plane in order.
        let over = planes
            .iter()
            .enumerate()
            .filter(|&(i, p)| i != base && shows(p))
            // SAFETY: each plane lists `count` resources.
            .filter_map(|(_, p)| crate::resource::host_copy(unsafe { *p.resources }))
            .collect();
        Some(Picture {
            frame,
            base: texture,
            over,
            #[cfg(feature = "diagnostics")]
            of: (resource as usize, draws),
        })
    }

    /// Shows it in our window. `called`: the frame's number as the title's
    /// call took it, for one that waited ([`crate::reflex`]).
    pub(super) fn show(
        &self,
        host: &crate::host::Host,
        gate: Option<crate::frame::Gate>,
        order: &mut Option<MutexGuard<'_, ()>>,
        called: Option<crate::reflex::Called>,
    ) {
        let shown = host.present(&self.base, &self.over, self.frame, gate, order, called);
        #[cfg(feature = "diagnostics")]
        super::blinks(self.frame, self.of.0 as This, shown, self.of.1);
        #[cfg(not(feature = "diagnostics"))]
        let _ = shown;
    }
}

/// What follows a present once the host's has returned, on its thread.
pub(super) fn made() {
    if let Some(hook) = ON_PRESENT.get() {
        hook();
    }
    // The profiler's frame: from present to present.
    larp_tracy::frame_mark();
}

/// A present behind what its queue holds, with what it goes by as the title's
/// call found it: the title goes on to its next frame meanwhile.
pub(super) struct HeldPresent {
    picture: Option<Picture>,
    reflex: crate::reflex::Called,
    inputs: crate::dlssfg::HeldInputs,
    /// When the frame is due on the screen, if its flip was let go early.
    gate: Option<crate::frame::Gate>,
    called: Instant,
}

impl HeldPresent {
    pub(super) fn called(picture: Option<Picture>, gate: Option<crate::frame::Gate>) -> Box<Self> {
        let behind = BEHIND.fetch_add(1, Relaxed) + 1;
        NOT_MADE.fetch_add(1, Relaxed);
        if behind <= 4 || behind.is_power_of_two() {
            tracing::info!(times = behind, "present: it waits its turn behind what its queue holds: {}", held_report().join("; "));
        }
        Box::new(HeldPresent {
            reflex: picture.as_ref().map_or_else(Default::default, |_| crate::reflex::present_called()),
            picture,
            inputs: crate::dlssfg::HeldInputs::take(),
            gate,
            called: Instant::now(),
        })
    }

    /// Its turn has come.
    fn make(mut self: Box<Self>) {
        LONGEST_US.fetch_max(self.called.elapsed().as_micros() as u64, Relaxed);
        self.inputs.give_back();
        if let Some(picture) = self.picture.take()
            && let Some(host) = crate::host::host()
        {
            let mut gate = self.gate.take();
            if let Some(gate) = &mut gate {
                gate.turn_came(Instant::now());
            }
            // (No order of the title's calls to keep: its call is over.)
            picture.show(host, gate, &mut None, Some(self.reflex));
            // The title may have let go of its textures since the call. They
            // stay until the card has run the copy, which was not sent then.
            crate::host::retire(picture);
        }
        made();
    }
}

impl Drop for HeldPresent {
    fn drop(&mut self) {
        NOT_MADE.fetch_sub(1, Relaxed);
    }
}

/// What the presents' thread has to do.
struct ToDo {
    /// Presents whose turn has come, with their queue and a reference to it.
    due: VecDeque<(usize, Box<HeldPresent>)>,
    /// A queue held something at a present: whether it goes on is looked at.
    look: bool,
}

static TO_DO: (Mutex<ToDo>, Condvar) = (Mutex::new(ToDo { due: VecDeque::new(), look: false }), Condvar::new());

/// How long a queue stands where it stands before the log says so.
const STANDS: Duration = Duration::from_secs(5);

/// The queue at `queue`, which the caller took a reference to, has come to
/// `present`. A leaf: called with the queue locked.
pub(super) fn due(queue: usize, present: Option<Box<HeldPresent>>) {
    if let Some(present) = present {
        lock(&TO_DO.0).due.push_back((queue, present));
        TO_DO.1.notify_one();
    }
}

/// The title presents and a queue still holds something. It is kept, and the
/// thread, started by the first such present, looks whether it goes on.
#[cold]
pub(super) fn held_at_present() {
    static THREAD: Once = Once::new();
    THREAD.call_once(|| {
        if let Err(e) = std::thread::Builder::new().name("larp-present".into()).spawn(make_presents) {
            // Without it a present that waits its turn would never be made.
            crate::host::fail(format_args!("no thread for the presents that wait behind what their queue holds: {e}"));
        }
    });
    let mut to_do = lock(&TO_DO.0);
    if !to_do.look {
        to_do.look = true;
        TO_DO.1.notify_one();
    }
}

/// The thread that makes the presents that waited, in the order their turns
/// came. It never ends; the process ends it.
fn make_presents() {
    crate::host::frame_thread();
    // As the thread that takes submissions over (`crate::submitahead`), so as
    // not to come behind the bulk workers.
    // SAFETY: this thread's own handle.
    unsafe {
        use windows::Win32::System::Threading::*;
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
    }
    let mut still = Still::default();
    let mut next = Instant::now();
    loop {
        match to_do(&mut still, &mut next) {
            Some((at, present)) => {
                let this = at as This;
                if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| present.make())).is_err() {
                    // As in the title's own call, which nothing unwinds out of.
                    // Without this thread the queue would stand here for good.
                    tracing::error!("present: making one that waited its turn panicked; aborting");
                    std::process::abort();
                }
                // Its place goes, and what the queue holds behind it goes on.
                {
                    let queue = queue(this);
                    let mut held = lock(&queue.held);
                    let place = held.pop_front();
                    debug_assert!(matches!(place, Some(Held::Present(None))));
                    queue.moved.fetch_add(1, Relaxed);
                }
                release_held(Releaser::Present);
                // The reference that came with it.
                release(this);
            }
            None => {
                next = Instant::now() + STANDS;
                if let Some(looks) = still.look() {
                    let seconds = u64::from(looks) * STANDS.as_secs();
                    for line in held_report() {
                        tracing::warn!("queues: one of them has stood at the same place for {seconds} s, and a wait is not passed before it is met: {line}");
                    }
                }
            }
        }
    }
}

/// Waits for a present to make, or, `None`, for `next` while a queue holds
/// something.
fn to_do(still: &mut Still, next: &mut Instant) -> Option<(usize, Box<HeldPresent>)> {
    let mut to_do = lock(&TO_DO.0);
    loop {
        if let Some(due) = to_do.due.pop_front() {
            return Some(due);
        }
        to_do.look &= any_waiting();
        let _noted = crate::stall::doing(crate::stall::Doing::Idle, 0);
        if to_do.look {
            let left = next.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            to_do = TO_DO.1.wait_timeout(to_do, left).unwrap_or_else(|e| e.into_inner()).0;
        } else {
            to_do = TO_DO.1.wait(to_do).unwrap_or_else(|e| e.into_inner());
            // The first look says where they stand, those after it whether they moved.
            (*still, *next) = (Still::default(), Instant::now());
        }
    }
}

/// The queues that held work back at the last look and how much each had let
/// go of by then, and for how many looks on end one of them has not moved.
#[derive(Default)]
struct Still {
    seen: Vec<(usize, u64)>,
    looks: u32,
}

impl Still {
    /// For how many looks one has stood still, where that is to be said: at
    /// the first of them, the second, the fourth and so on.
    fn look(&mut self) -> Option<u32> {
        // (Queues on the list, which is locked: live ones.)
        let now: Vec<_> = lock(&WAITING)
            .iter()
            .map(|&q| (q, queue(q as This)))
            // A wait with nothing behind it holds nothing back. Not waiting for
            // a queue's lock, which comes before the list's: who has it moves it.
            .filter(|(_, queue)| queue.held.try_lock().is_ok_and(|held| held.iter().any(|h| !is_wait(h))))
            .map(|(q, queue)| (q, queue.moved.load(Relaxed)))
            .collect();
        let still = now.iter().any(|queue| self.seen.contains(queue));
        self.looks = if still { self.looks + 1 } else { 0 };
        self.seen = now;
        self.looks.is_power_of_two().then_some(self.looks)
    }
}

/// `LARP_PRESENT_FORCE=1`: a trial, off by default. What the queues still
/// hold at a present runs then and there, past waits that are not met, as it
/// did before presents could wait. The log's line counts it ([`line`]).
pub(super) fn force() -> bool {
    static FORCE: OnceLock<bool> = OnceLock::new();
    *FORCE.get_or_init(|| {
        let on = std::env::var("LARP_PRESENT_FORCE").as_deref() == Ok("1");
        if on {
            tracing::warn!("queues (LARP_PRESENT_FORCE, non-parity): a present runs what the queues hold past waits that are not met");
        }
        on
    })
}

fn is_wait<T>(held: &Held<T>) -> bool {
    matches!(held, Held::Wait(..) | Held::Value(_))
}

/// How many submissions come before the next wait.
fn submissions_ahead<T>(held: &VecDeque<Held<T>>) -> u64 {
    held.iter().take_while(|h| !is_wait(h)).filter(|h| matches!(h, Held::Run(..))).count() as u64
}

/// The trial's pass. A wait a queue stands at is taken off it one at a time,
/// and what that lets run may meet the next.
#[cold]
pub(super) fn force_held() {
    let one = releasing(Releaser::Present);
    loop {
        drain_held();
        let queues = lock(&WAITING).clone();
        let mut passed = false;
        for q in queues {
            // (A live queue: none is freed while `RELEASING` is held.)
            let mut held = lock(&queue(q as This).held);
            if !held.front().is_some_and(is_wait) {
                continue;
            }
            let wait = held.pop_front();
            queue(q as This).moved.fetch_add(1, Relaxed);
            let ran = submissions_ahead(&held);
            #[cfg(feature = "diagnostics")]
            crate::copystat::add(crate::copystat::C::Forced, ran);
            RAN_UNMET.fetch_add(ran, Relaxed);
            if WAITS_PASSED.fetch_add(1, Relaxed) < 16 {
                let what = match &wait {
                    Some(Held::Wait(fence, value)) => {
                        format!("the fence {:#x} to reach {value} (now {})", fence.addr(), crate::fence::value(fence.as_this()))
                    }
                    Some(Held::Value(wait)) => format!("a memory value: {wait:?}"),
                    _ => unreachable!(),
                };
                tracing::warn!(
                    submissions = ran,
                    "queues (LARP_PRESENT_FORCE): the queue {q:#x} goes on at a present past a wait that is not met, for {what}"
                );
            }
            passed = true;
        }
        if !passed {
            break;
        }
    }
    drop(one);
    // As every holder of `RELEASING` ([`RECHECK`]).
    if crate::renderopt::release_held() && RECHECK.load(std::sync::atomic::Ordering::SeqCst) {
        release_held(Releaser::Present);
    }
}

/// The log's line, since the start: what presents found held, and what the trial
/// ran before its time. Those two numbers stay 0 without it whatever happens: that
/// nothing else passes a wait is [`drain_held`]'s doing. What it takes as met with
/// no value to compare is the last number.
pub(crate) fn line() {
    tracing::info!(
        forced = force(),
        "presents and held work since the start: {} presents, {} of them put behind what their queue held, to be made in \
         their turn ({} not made yet, the longest wait {:.1} ms); waits taken off the queues: {} met, {} passed unmet; \
         submissions run before their wait was met: {} (only the trial LARP_PRESENT_FORCE moves these two); waits let by \
         as met with no value to compare: {} (expected 0)",
        FRAMES.load(Relaxed),
        BEHIND.load(Relaxed),
        NOT_MADE.load(Relaxed),
        LONGEST_US.load(Relaxed) as f64 / 1e3,
        WAITS_MET.load(Relaxed),
        WAITS_PASSED.load(Relaxed),
        RAN_UNMET.load(Relaxed),
        crate::list::waits_unread(),
    );
}

#[cfg(test)]
mod tests {
    use std::ptr::null;

    use super::*;
    use crate::object::{self, S_OK};
    use crate::queue::tests::{BOUND, apart_of};
    use crate::queue::{QUEUE_IIDS, QueueDesc, create, present, signal, wait};

    /// In a process of its own: the counts, the hook and the thread are the process's.
    fn apart(test: &str, variables: &[(&str, &str)]) -> bool {
        apart_of("queue::presents::tests", test, variables)
    }

    fn a_queue() -> This {
        let desc = QueueDesc { kind: 0, priority: 0, flags: 0, nodes: 0 };
        let mut q = null();
        assert_eq!(create(null(), &desc, &QUEUE_IIDS[0], &mut q), S_OK);
        q
    }

    fn fences<const N: usize>() -> [This; N] {
        std::array::from_fn(|_| {
            let mut fence = null();
            assert_eq!(crate::fence::create(null(), 0, 0, &crate::fence::FENCE_IIDS[0], &mut fence), S_OK);
            fence
        })
    }

    fn values<const N: usize>(fences: [This; N]) -> [u64; N] {
        fences.map(crate::fence::value)
    }

    /// The title's present, with no plane: it goes its way through the queue with nothing to show.
    fn presents(q: This) {
        assert_eq!(present(q, 0, null(), null()), S_OK);
    }

    fn until(what: &str, mut done: impl FnMut() -> bool) {
        let end = Instant::now() + BOUND;
        while !done() {
            assert!(Instant::now() < end, "{what}: not within {BOUND:?}");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// Gives the queue back once only the test has it: the presents' thread lets go of its own reference last.
    fn give_back(q: This) {
        until("the queue let go of", || {
            object::add_ref(q);
            object::release(q) == 1
        });
        assert_eq!(release(q), 0);
    }

    /// What each present found once it was made: the values of the fences [`WATCHED`], and whether it was made in the
    /// title's call. With `HOLD` on it takes until that is off.
    static WATCHED: Mutex<Vec<usize>> = Mutex::new(Vec::new());
    static FOUND: Mutex<Vec<(Vec<u64>, bool)>> = Mutex::new(Vec::new());
    static HOLD: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());

    fn found() {
        let values = lock(&WATCHED).iter().map(|&fence| crate::fence::value(fence as This)).collect();
        let in_call = std::thread::current().name() != Some("larp-present");
        lock(&FOUND).push((values, in_call));
        let hold = lock(&HOLD.0);
        drop(HOLD.1.wait_timeout_while(hold, BOUND, |hold| *hold).unwrap_or_else(|e| e.into_inner()));
    }

    fn watch<const N: usize>(fences: [This; N]) {
        crate::queue::on_present(found);
        *lock(&WATCHED) = fences.map(|fence| fence as usize).to_vec();
    }

    /// Presents behind what their queue held, those not made yet, waits passed and submissions run unmet.
    fn counts() -> [u64; 4] {
        [&BEHIND, &NOT_MADE, &WAITS_PASSED, &RAN_UNMET].map(|n| n.load(Relaxed))
    }

    /// The queue the title presents on stands at a wait, and another queue at one of its own. The calls are over at
    /// once and nothing of either queue runs. Once the wait is met everything goes in the order it was given, each
    /// present in its place, and the other queue still stands.
    #[test]
    fn a_present_waits_its_turn_and_passes_no_wait_of_any_queue() {
        if apart("a_present_waits_its_turn_and_passes_no_wait_of_any_queue", &[]) {
            return;
        }
        let (q, other) = (a_queue(), a_queue());
        let [gate, other_gate, before, behind, last, others] = fences();
        watch([before, behind, last, others]);
        // Nothing held: made in the call, and no thread is asked for anything.
        presents(q);
        assert_eq!(*lock(&FOUND), [(vec![0; 4], true)]);
        assert_eq!((counts(), lock(&TO_DO.0).look), ([0; 4], false));

        assert_eq!(wait(q, gate, 1), S_OK);
        assert_eq!(signal(q, before, 1), S_OK);
        assert_eq!(wait(other, other_gate, 1), S_OK);
        assert_eq!(signal(other, others, 1), S_OK);
        let frames = FRAMES.load(Relaxed);
        presents(q);
        assert_eq!(signal(q, behind, 1), S_OK);
        presents(q);
        assert_eq!(signal(q, last, 1), S_OK);
        assert_eq!(FRAMES.load(Relaxed), frames + 2, "a frame ends with the title's call");
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(values([before, behind, last, others]), [0; 4], "a wait was passed unmet");
        assert_eq!((lock(&FOUND).len(), counts()), (1, [2, 2, 0, 0]));
        let said = held_report().join(" ");
        assert!(said.contains("a wait for the fence") && said.contains("2 presents"), "{said}");

        assert_eq!(crate::fence::signal(gate, 1), S_OK);
        until("the queue ran to its end", || values([last]) == [1]);
        assert_eq!(values([before, behind, last, others]), [1, 1, 1, 0]);
        let [first, second] = [vec![1, 0, 0, 0], vec![1, 1, 0, 0]].map(|values| (values, false));
        assert_eq!(lock(&FOUND)[1..], [first, second]);
        assert_eq!(counts(), [2, 0, 0, 0]);
        assert_eq!(WAITS_MET.load(Relaxed), 1);

        // The other queue goes on standing. This one holds nothing: made in the call again.
        presents(q);
        assert_eq!(lock(&FOUND).last(), Some(&(vec![1, 1, 1, 0], true)));
        assert_eq!((counts(), values([others])), ([2, 0, 0, 0], [0]));
        assert_eq!(crate::fence::signal(other_gate, 1), S_OK);
        assert_eq!((values([others]), WAITS_MET.load(Relaxed), any_waiting()), ([1], 2, false));
        line();
        give_back(q);
        give_back(other);
    }

    /// While a present is made nothing behind it goes on, whoever looks at the queues, and none of the title's calls
    /// waits for it: not the signal that met the wait, nor the next present, which goes behind.
    #[test]
    fn a_queue_stands_while_its_present_is_made_and_no_call_waits_for_it() {
        if apart("a_queue_stands_while_its_present_is_made_and_no_call_waits_for_it", &[]) {
            return;
        }
        let q = a_queue();
        let [gate, behind, last] = fences();
        watch([behind, last]);
        *lock(&HOLD.0) = true;
        assert_eq!(wait(q, gate, 1), S_OK);
        presents(q);
        assert_eq!(signal(q, behind, 1), S_OK);
        let began = Instant::now();
        assert_eq!(crate::fence::signal(gate, 1), S_OK);
        until("the present begun", || lock(&FOUND).len() == 1);
        for by in [Releaser::Queue, Releaser::Fence, Releaser::Helper, Releaser::Watcher, Releaser::Present] {
            release_held(by);
        }
        presents(q);
        assert_eq!(signal(q, last, 1), S_OK);
        // The title lets the queue go meanwhile: it lives until the present is made.
        object::add_ref(q);
        assert_eq!(release(q), 2);
        assert_eq!((values([behind, last]), counts()), ([0, 0], [2, 2, 0, 0]));
        assert!(held_report().join(" ").contains("stands at a present being made"));
        assert!(began.elapsed() < BOUND / 2, "a call waited for the present");
        *lock(&HOLD.0) = false;
        HOLD.1.notify_all();
        until("the queue ran to its end", || values([last]) == [1]);
        assert_eq!(*lock(&FOUND), [(vec![0, 0], false), (vec![1, 0], false)]);
        assert_eq!(counts(), [2, 0, 0, 0]);
        give_back(q);
    }

    /// What meets the wait comes from the title's next frame, on the very thread that presents. (Kept in its present
    /// it would never get there.)
    #[test]
    fn the_thread_that_presents_may_meet_the_wait_itself() {
        if apart("the_thread_that_presents_may_meet_the_wait_itself", &[]) {
            return;
        }
        let (q, other) = (a_queue(), a_queue());
        let [gate, done] = fences();
        watch([done]);
        for frame in 1..=50 {
            assert_eq!(wait(q, gate, frame), S_OK);
            presents(q);
            assert_eq!(signal(q, done, frame), S_OK);
            assert_eq!(values([done]), [frame - 1]);
            assert_eq!(signal(other, gate, frame), S_OK);
            until("the frame", || values([done]) == [frame]);
        }
        let found: Vec<_> = (0..50).map(|before| (vec![before], false)).collect();
        assert_eq!((&*lock(&FOUND), counts()), (&found, [50, 0, 0, 0]));
        give_back(q);
        give_back(other);
    }

    /// The trial: the present runs what every queue holds, at once and past the waits, is made in the call, and all
    /// of it is counted.
    #[test]
    fn the_trial_passes_the_waits_at_the_present_and_counts_them() {
        if apart("the_trial_passes_the_waits_at_the_present_and_counts_them", &[("LARP_PRESENT_FORCE", "1")]) {
            return;
        }
        let (q, other) = (a_queue(), a_queue());
        let [gate, first, second, others] = fences();
        watch([first, second, others]);
        assert_eq!(wait(q, gate, 1), S_OK);
        assert_eq!(signal(q, first, 1), S_OK);
        assert_eq!(wait(q, gate, 2), S_OK);
        assert_eq!(signal(q, second, 1), S_OK);
        assert_eq!(wait(other, gate, 3), S_OK);
        assert_eq!(signal(other, others, 1), S_OK);
        presents(q);
        assert_eq!(*lock(&FOUND), [(vec![1; 3], true)]);
        assert_eq!((counts(), any_waiting()), ([0, 0, 3, 0], false));
        give_back(q);
        give_back(other);

        // The submissions it counts are those a passed wait held back.
        let retain = || crate::fence::FenceRef::retain(gate);
        let run = |id: u64| Held::Run(vec![id], vec![0], [0; 2]);
        let mut held = VecDeque::from([run(1), Held::Signal(retain(), 1), run(2), Held::Wait(retain(), 9), run(3)]);
        assert_eq!(submissions_ahead(&held), 2);
        held.drain(..3);
        assert_eq!(submissions_ahead(&held), 0);
    }

    #[test]
    fn the_trial_is_off_unless_asked_for() {
        assert!(std::env::var_os("LARP_PRESENT_FORCE").is_some() || !force());
    }

    /// A queue that stands is said after one look, two, four, and only while it does not move. It is never let go on.
    #[test]
    fn a_queue_that_stands_still_is_said_now_and_then_and_kept() {
        if apart("a_queue_that_stands_still_is_said_now_and_then_and_kept", &[]) {
            return;
        }
        let q = a_queue();
        let [gate, behind] = fences();
        let mut still = Still::default();
        assert_eq!(wait(q, gate, 1), S_OK);
        assert_eq!(wait(q, gate, 2), S_OK);
        assert_eq!([(); 2].map(|()| still.look()), [None; 2], "nothing is held back yet");
        assert_eq!(signal(q, behind, 1), S_OK);
        assert_eq!([(); 6].map(|()| still.look()), [None, Some(1), Some(2), None, Some(4), None]);
        assert_eq!(values([behind]), [0]);
        assert_eq!(crate::fence::signal(gate, 1), S_OK);
        // It stands again, but further on.
        assert_eq!([(); 2].map(|()| still.look()), [None, Some(1)]);
        assert_eq!(crate::fence::signal(gate, 2), S_OK);
        assert_eq!((still.look(), values([behind])), (None, [1]));
        give_back(q);
    }

    /// The title frees the queue with a present on it: the present goes with it, and none is owed.
    #[test]
    fn a_queue_let_go_of_takes_the_present_it_holds_with_it() {
        if apart("a_queue_let_go_of_takes_the_present_it_holds_with_it", &[]) {
            return;
        }
        let q = a_queue();
        let [gate] = fences();
        watch([gate]);
        assert_eq!(wait(q, gate, 1), S_OK);
        presents(q);
        assert_eq!(counts(), [1, 1, 0, 0]);
        assert_eq!(release(q), 0);
        assert_eq!((counts(), any_waiting()), ([1, 0, 0, 0], false));
        assert_eq!(crate::fence::signal(gate, 1), S_OK);
        // The next one is as any other.
        let q = a_queue();
        presents(q);
        assert_eq!(*lock(&FOUND), [(vec![1], true)]);
        give_back(q);
    }
}
