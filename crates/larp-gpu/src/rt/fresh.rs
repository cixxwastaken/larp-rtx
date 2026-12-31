//! What rays find at a top level before the title has built it.
//!
//! The title's lists are translated side by side: one that traces a top level
//! may be recorded before the one that builds it, though the title submits the
//! build first. So a dispatch is given the top level's own address, known build
//! or not ([`super::structure`]). A top level is built in place at that address
//! ([`super::placed`]), and the order of the card alone says what the rays find,
//! as on the console.
//!
//! That leaves the address the card reaches before any build. The title asks for
//! each of its top levels as a block of its own ([`super::block`]), so an empty
//! top level of ours is built at the start of every block, once, ahead of the
//! lists of the first submission after the block is made (`Host::submit`, under
//! the submission lock, on the graphics queue; whatever the compute queue is sent
//! from then on goes behind it). The title has the address only once
//! [`super::block`] returns: each list that builds or traces there is submitted
//! then or later, to whichever queue. So the empty one is never behind a build of
//! the title's, and nothing has to be remembered of what was built where.
//!
//! Adapted from Bedrock (GPL-3.0-or-later, `crates/larp-gpu/src/rt/fresh.rs`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use windows::Win32::Graphics::Direct3D12::*;
use windows::core::Interface;

use crate::host::HostList;
use crate::sparse::{Span, Sparse};

/// `LARP_RT_ORDER=0`, for comparison only: a dispatch recorded before the build it traces gets
/// the layer's empty top level again (or is dropped, on Radeon), and bottom levels are not looked
/// for at the submission ([`super::late`]). Never asked where a dispatch knows the build it traces.
pub(super) fn on() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| on_for(std::env::var("LARP_RT_ORDER").ok().as_deref()))
}

fn on_for(value: Option<&str>) -> bool {
    !value.map(str::trim).is_some_and(|v| v == "0" || v.eq_ignore_ascii_case("off") || v.eq_ignore_ascii_case("false"))
}

/// The empty top level at the start of a block. The block, the heap slots that show its address
/// and the lists that were given it before a build was known hold it: its bytes stay mapped, and
/// its address no other buffer's, for as long as rays may be sent there.
pub(crate) struct Fresh {
    resource: ID3D12Resource,
    at: u64,
    /// The memory of its bytes, in a reserved block.
    _span: Option<Span>,
}

// SAFETY: D3D12 objects are free-threaded.
unsafe impl Send for Fresh {}
// SAFETY: as above.
unsafe impl Sync for Fresh {}

impl Fresh {
    pub(super) fn resource(&self) -> &ID3D12Resource {
        &self.resource
    }

    /// `list` keeps it until it is reset.
    pub(super) fn keep(self: &Arc<Self>, list: &HostList) {
        if list.first(Arc::as_ptr(self) as usize) {
            list.hold(Box::new(self.clone()));
        }
    }
}

/// Those to be built ahead of the next submission's lists.
struct Queue<T> {
    any: AtomicBool,
    waiting: Mutex<Vec<T>>,
}

impl<T> Queue<T> {
    const fn new() -> Self {
        Queue { any: AtomicBool::new(false), waiting: Mutex::new(Vec::new()) }
    }

    fn waiting(&self) -> MutexGuard<'_, Vec<T>> {
        self.waiting.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn put(&self, one: T) {
        let mut waiting = self.waiting();
        waiting.push(one);
        self.any.store(true, Ordering::Release);
    }

    /// Each is taken once. No lock where there is none, as at nearly every submission.
    fn take(&self) -> Vec<T> {
        if !self.any.load(Ordering::Acquire) {
            return Vec::new();
        }
        let mut waiting = self.waiting();
        self.any.store(false, Ordering::Relaxed);
        std::mem::take(&mut *waiting)
    }
}

static QUEUE: Queue<Arc<Fresh>> = Queue::new();

/// The empty top level of a block just made (`resource`, `width` bytes at `at`), before the title
/// is told the address. `None` where the block is too small for one, or has no memory now: rays
/// sent there before a build are known by then are given the layer's own and counted
/// ([`super::missed`]).
pub(super) fn begin(
    len: u64, resource: &ID3D12Resource, sparse: Option<&Arc<Sparse>>, at: u64, width: u64,
) -> Option<Arc<Fresh>> {
    if len == 0 || width < len {
        return None;
    }
    let span = match sparse {
        Some(sparse) => Some(sparse.span(0, len)?),
        None => None,
    };
    let fresh = Arc::new(Fresh { resource: resource.clone(), at, _span: span });
    QUEUE.put(fresh.clone());
    Some(fresh)
}

/// Those that go ahead of the submission being prepared. To be taken before the memory of its
/// lists is mapped (`crate::sparse::send`): theirs is mapped with it, or was before.
pub(crate) fn take() -> Vec<Arc<Fresh>> {
    QUEUE.take()
}

pub(super) fn inputs() -> D3D12_BUILD_RAYTRACING_ACCELERATION_STRUCTURE_INPUTS {
    D3D12_BUILD_RAYTRACING_ACCELERATION_STRUCTURE_INPUTS {
        Type: D3D12_RAYTRACING_ACCELERATION_STRUCTURE_TYPE_TOP_LEVEL,
        DescsLayout: D3D12_ELEMENTS_LAYOUT_ARRAY,
        ..Default::default()
    }
}

/// Builds each of `fresh` on `list`, an open list of the layer's that holds nothing else.
pub(crate) fn record(list: &ID3D12GraphicsCommandList, fresh: &[Arc<Fresh>]) -> windows::core::Result<()> {
    let Some(ready) = super::made() else { return Ok(()) };
    let list = list.cast::<ID3D12GraphicsCommandList4>()?;
    let wait = [super::uav_barrier()];
    // SAFETY: an open list. The blocks and the scratch live until it has run; nothing else is in
    // the blocks yet, and each build waits for the one before it, whose scratch it takes.
    unsafe {
        list.ResourceBarrier(&wait);
        for one in fresh {
            list.BuildRaytracingAccelerationStructure(
                &D3D12_BUILD_RAYTRACING_ACCELERATION_STRUCTURE_DESC {
                    DestAccelerationStructureData: one.at,
                    Inputs: inputs(),
                    SourceAccelerationStructureData: 0,
                    ScratchAccelerationStructureData: ready.empty_scratch.GetGPUVirtualAddress(),
                },
                None,
            );
            list.ResourceBarrier(&wait);
        }
    }
    super::missed::count(super::missed::FRESH, fresh.len() as u64);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Queue, on_for};

    #[test]
    fn the_cards_order_decides_unless_turned_off() {
        for on in [None, Some(""), Some("1"), Some("unknown")] {
            assert!(on_for(on));
        }
        for off in ["0", " 0 ", "off", "False"] {
            assert!(!on_for(Some(off)));
        }
    }

    #[test]
    fn each_is_taken_once_and_by_the_first_submission_after_it() {
        let queue = Queue::new();
        assert!(queue.take().is_empty());
        queue.put(1);
        queue.put(2);
        assert_eq!(queue.take(), [1, 2]);
        assert!(queue.take().is_empty());
        queue.put(3);
        assert_eq!(queue.take(), [3]);
    }

    /// The title learns the address after the empty one is in the queue: the submission of a list
    /// recorded with it finds it there, whichever threads made, recorded and submitted.
    #[test]
    fn a_list_that_names_the_address_never_goes_ahead_of_it() {
        use std::sync::atomic::{AtomicU64, Ordering};
        static QUEUE: Queue<u64> = Queue::new();
        const BLOCKS: u64 = 20_000;
        // The newest address the title was told; what the submissions have built so far.
        let told = AtomicU64::new(0);
        let mut built = 0;
        std::thread::scope(|threads| {
            threads.spawn(|| {
                for at in 1..=BLOCKS {
                    QUEUE.put(at);
                    told.store(at, Ordering::Release);
                }
            });
            while built < BLOCKS {
                let traced = told.load(Ordering::Acquire);
                for at in QUEUE.take() {
                    assert_eq!(at, built + 1, "each once, in the order they were made");
                    built = at;
                }
                assert!(built >= traced, "a dispatch reaches {traced} with only {built} there");
            }
        });
    }
}
