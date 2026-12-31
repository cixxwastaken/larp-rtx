//! Bottom levels a top level finds only as its list is submitted.
//!
//! The pass that puts a bottom level's card address in place of its title's in
//! each instance ([`super::INSTANCES`]) looks it up in a table made as the top
//! level's build is recorded ([`super::Live`]). A bottom level whose build is
//! translated after that, on another list, is not in the table, though the
//! title may submit that list first: on the console the build has run by the
//! time the instance names it. So the pass looks in a second table ahead of the
//! first ([`Late`]): empty as it is recorded, filled by a step of the list's
//! submission with the bottom levels submitted since the first was made, where
//! it does not give them as they are now ([`found`]). Those steps run under the
//! submission lock, in the order of the lists: what a record says is submitted
//! then is ahead of this list in the card's order, and nothing else is.
//!
//! Which were submitted since is told by a log of their names ([`submitted`]),
//! kept under the lock of the records ([`super::MAP`], taken before the log's):
//! a step looks at the few it needs, not at the thousands that stand.
//!
//! Adapted from Bedrock (GPL-3.0-or-later, `crates/larp-gpu/src/rt/late.rs`).

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use super::{Generation, Live, NONE};
use crate::host::HostList;

/// Bottom levels one table has room for: those of several frames that stream. The instances of
/// any past it stay without theirs, and the card counts them ([`super::missed`]).
const ROOM: usize = 1024;

/// Bytes of a table's head, whose first dword is how many entries follow, and of an entry: the
/// title's address, the card's, the offset of the copy of its positions, a dword of nothing.
const HEAD: usize = 16;
const ENTRY: usize = 24;

/// The second table of an instance pass, in its list's upload memory.
pub(super) struct Late {
    data: *mut u8,
    /// Once: the card may still read it when the title submits the list again (as the first
    /// table is patched once, [`Live::settle`]).
    filled: std::sync::Once,
    /// What it names, held for as long as the top level built from it stands or its list keeps it.
    held: OnceLock<Vec<Arc<Generation>>>,
}

// SAFETY: `data` is written by one step, ahead of the card's first read of it, while the list
// that holds that memory is being submitted. The generations are the map's own.
unsafe impl Send for Late {}
// SAFETY: as above.
unsafe impl Sync for Late {}

impl Late {
    /// An empty one, and its card address. `None` without upload memory.
    pub(super) fn new(list: &HostList) -> Option<(Arc<Late>, u64)> {
        let (gpu, data) = list.scratch((HEAD + ROOM * ENTRY) as u64)?;
        // SAFETY: that much upload memory, the list's own until its reset.
        unsafe { write(data, &[]) };
        Some((Arc::new(Late { data, filled: std::sync::Once::new(), held: OnceLock::new() }), gpu))
    }

    /// At a submission of its list: puts `found` in, in the order of the names.
    pub(super) fn fill(&self, found: impl FnOnce() -> Vec<(u64, Arc<Generation>)>) {
        self.filled.call_once(|| {
            let mut found = found();
            if found.is_empty() {
                return;
            }
            found.truncate(ROOM);
            super::missed::count(super::missed::LATE, found.len() as u64);
            let entries: Vec<Entry> = found.iter().map(|(name, g)| Entry { name: *name, gpu: g.gpu, copy: copy_of(g) }).collect();
            // SAFETY: the list is not reset while it is submitted, no submission of it has read
            // the table yet, and there is room for `ROOM` entries.
            unsafe { write(self.data, &entries) };
            let _ = self.held.set(found.into_iter().map(|(_, g)| g).collect());
        });
    }
}

/// Where the pool has `g`'s copy of its positions.
pub(super) fn copy_of(g: &Generation) -> u32 {
    g.range.as_ref().map_or(NONE, |r| r.at as u32)
}

struct Entry {
    name: u64,
    gpu: u64,
    copy: u32,
}

/// Writes a table of `entries`, which are in the order of their names, each once.
///
/// # Safety
/// `data` is on 16 bytes and has room for them behind the head; nothing reads it now.
unsafe fn write(data: *mut u8, entries: &[Entry]) {
    debug_assert!(entries.is_sorted_by(|a, b| a.name < b.name));
    // SAFETY: the caller's.
    unsafe {
        for (i, e) in entries.iter().enumerate() {
            data.add(HEAD + i * ENTRY).cast::<[u64; 3]>().write([e.name, e.gpu, u64::from(e.copy)]);
        }
        data.cast::<[u32; 4]>().write([entries.len() as u32, 0, 0, 0]);
    }
}

/// The bottom levels submitted since `live` was made that it does not give as they are now, in
/// the order of their names, for a list it was made for (`list`) at that list's submission.
pub(super) fn found(live: &Live, list: u64) -> Vec<(u64, Arc<Generation>)> {
    if !super::fresh::on() || LOGGED.load(Ordering::Acquire) == live.logged {
        return Vec::new();
    }
    let guard = super::map_read();
    let Some(m) = guard.as_ref() else { return Vec::new() };
    let names = LOG.lock().unwrap_or_else(|e| e.into_inner()).since(live.logged);
    names
        .into_iter()
        .filter_map(|name| {
            // (what this list built itself ahead of the top level was in the map as `live` was made)
            let g = m.get(&name)?.submitted.as_ref().filter(|g| !g.top && g.list != list)?;
            (!live.awaits(name, g.build)).then(|| (name, g.clone()))
        })
        .collect()
}

/// The names of the bottom levels submitted last, the oldest first.
struct Log {
    names: VecDeque<u64>,
    /// How many were put in, those forgotten too.
    put: u64,
    most: usize,
}

impl Log {
    const fn new(most: usize) -> Self {
        Log { names: VecDeque::new(), put: 0, most }
    }

    fn put(&mut self, name: u64) {
        if self.names.len() == self.most {
            self.names.pop_front();
        }
        self.names.push_back(name);
        self.put += 1;
    }

    /// Those put in after the first `seen`, as far as it goes back, in order, each once.
    fn since(&self, seen: u64) -> Vec<u64> {
        let n = usize::try_from(self.put.saturating_sub(seen)).map_or(self.names.len(), |n| n.min(self.names.len()));
        let mut names: Vec<u64> = self.names.range(self.names.len() - n..).copied().collect();
        names.sort_unstable();
        names.dedup();
        names
    }
}

/// (Far more than one table has room for.)
static LOG: Mutex<Log> = Mutex::new(Log::new(16 * ROOM));
/// [`Log::put`], read without its lock.
static LOGGED: AtomicU64 = AtomicU64::new(0);

/// The bottom level `name` is submitted now, and is not what stood there before. Under the
/// records' lock ([`super::map`]).
pub(super) fn submitted(name: u64) {
    let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    log.put(name);
    LOGGED.store(log.put, Ordering::Release);
}

/// How far the log is, for a table made now. Under the records' lock.
pub(super) fn logged() -> u64 {
    LOGGED.load(Ordering::Acquire)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rt::cpu_overhaul_tests::{structure, warp_buffer_of, warp_device};
    use crate::rt::{LiveCache, LiveGpu, LiveSlab, Recordings, live_with, map};
    use std::collections::BTreeMap;
    use std::sync::RwLock;
    use windows::Win32::Graphics::Direct3D12::ID3D12Resource;

    #[test]
    fn the_log_gives_each_name_since_once_as_far_as_it_goes_back() {
        let mut log = Log::new(4);
        assert!(log.since(0).is_empty());
        for name in [9, 3, 9, 7] {
            log.put(name);
        }
        assert_eq!(log.since(0), [3, 7, 9]);
        assert_eq!(log.since(2), [7, 9]);
        assert_eq!(log.since(3), [7]);
        assert!(log.since(4).is_empty());
        log.put(1);
        assert_eq!(log.since(0), [1, 3, 7, 9], "what it still knows");
    }

    /// Records a bottom level at `name` on `list`, as [`crate::rt::publish_builds`] does.
    fn recorded(name: u64, gpu: u64, list: u64, resource: &ID3D12Resource) -> Recordings {
        let mut recording = Recordings::default();
        let mut guard = map();
        recording.put(guard.get_or_insert_with(BTreeMap::new), name, list, structure(resource, gpu, false));
        recording
    }

    /// A mapped table as the card would read it, in memory of the test's.
    fn uploaded(memory: &mut Vec<u64>, table: &[u64]) -> LiveGpu {
        *memory = table.to_vec();
        let data = memory.as_mut_ptr().cast();
        let slab = Arc::new(LiveSlab { resource: None, data, gpu: 0, cap: 8 * table.len() as u64, bytes: None });
        LiveGpu { slab, table_gpu: 0, offsets_gpu: 0 }
    }

    /// The title's lists are translated side by side. The one that builds the top level can be
    /// translated ahead of those that build what its instances name, and submitted behind them:
    /// what is submitted ahead of it is found at its submission, whatever the table made at its
    /// translation knew of it, and nothing else is.
    #[test]
    fn a_top_level_finds_what_was_submitted_ahead_of_it() {
        let Some(device) = warp_device() else {
            eprintln!("no WARP device: late bottom levels not checked");
            return;
        };
        let resource = warp_buffer_of(&device, 256).expect("a WARP buffer");
        // (addresses and lists no other test has: the map is the process's)
        let at = |i: u64| 0x7A5E_1A7E_0000u64 + i * 0x100;
        let [standing, awaited, other_first, unknown, moved, own, behind] = [0, 1, 2, 3, 4, 5, 6].map(at);
        let [top, builds, streams, later] = [1, 2, 3, 4].map(|i| 0x7A5E_1A00u64 + i);
        recorded(standing, standing, builds, &resource).submit();
        recorded(moved, moved, builds, &resource).submit();
        let first = recorded(awaited, awaited, builds, &resource);
        let cancelled = recorded(other_first, other_first, builds, &resource);
        // Its own, ahead of the top level in the same list.
        let mine = recorded(own, own, top, &resource);

        let (cache, mut memory) = (RwLock::new(LiveCache::new()), Vec::new());
        let live = live_with(top, &cache, |table, _| Some(uploaded(&mut memory, table)));
        assert!(found(&live, top).is_empty(), "nothing was submitted since");

        // Translated after the top level, submitted before it.
        first.submit();
        drop(cancelled);
        recorded(other_first, other_first + 0x40, streams, &resource).submit();
        recorded(unknown, unknown + 0x40, streams, &resource).submit();
        recorded(moved, moved + 0x40, streams, &resource).submit();
        mine.submit();
        // Translated and not submitted by then: the top level's list goes ahead of it.
        let pending = recorded(behind, behind, later, &resource);
        live.settle();
        let seen: Vec<_> = found(&live, top)
            .into_iter()
            .filter(|(name, _)| (at(0)..at(16)).contains(name))
            .map(|(name, g)| (name, g.gpu))
            .collect();
        assert_eq!(
            seen,
            [(other_first, other_first + 0x40), (unknown, unknown + 0x40), (moved, moved + 0x40)],
            "what the first table lacks, or gives as it was; not what it gives as it is"
        );
        // The first table keeps the build it waited for, and only that one.
        let names: Vec<u64> = memory.chunks_exact(2).map(|e| e[0]).collect();
        assert!(names.contains(&awaited) && names.contains(&standing) && names.contains(&own));
        assert!(!names.contains(&other_first) && !names.contains(&unknown) && !names.contains(&behind));

        drop(pending);
        drop((live, cache));
        let gone: Vec<_> = {
            let mut guard = map();
            let m = guard.as_mut().unwrap();
            (0..16).filter_map(|i| m.remove(&at(i))).collect()
        };
        drop(gone);
    }

    /// The instance pass itself, on the software adapter: an instance has the bottom level its
    /// late table names, else the one of the first table, else none and is counted.
    #[test]
    fn the_card_looks_in_the_late_table_first() {
        use crate::host::transition;
        use crate::rt::cpu_overhaul_tests::warp_heap_buffer;
        use crate::rt::{INSTANCES, INSTANCES_ROOT, pass};
        use windows::Win32::Graphics::Direct3D12::*;

        let Some(device) = warp_device() else {
            eprintln!("no WARP device: the instance pass is not checked");
            return;
        };
        let pass = pass(&device, "test instances", INSTANCES, &INSTANCES_ROOT).expect("the instance pass");
        const COUNT: usize = 5;
        let (host, high) = (0x9_0000_0000u64, 0x7_0000_0000u64);
        // In the first table alone, in both (moved since), in the late one alone, in none; none named.
        let names = [high + 0x100, high + 0x200, 0x300, high + 0x250, 0];
        let table: [[u64; 2]; 2] = [[high + 0x100, host + 1], [high + 0x200, host + 2]];
        let copies = [11u32, 12, 0, 0];
        let late = [(0x300, host + 0x30, 33), (high + 0x200, host + 0x20, 22)].map(|(name, gpu, copy)| Entry { name, gpu, copy });
        // The upload buffer's parts, and the result's: the instances, the misses, their copies.
        let (src, first, beside, second, none) = (0usize, 512, 768, 1024, 1280);
        let (misses, array, bytes) = (512u64, 768u64, 1024u64);
        // SAFETY: a device of the test's own; every buffer lives until the wait at the end, and
        // each write stays in the part it is for.
        let run = |lates: usize| unsafe {
            let input = warp_heap_buffer(&device, 1536, D3D12_HEAP_TYPE_UPLOAD).unwrap();
            let out = warp_buffer_of(&device, bytes).unwrap();
            let back = warp_heap_buffer(&device, bytes, D3D12_HEAP_TYPE_READBACK).unwrap();
            let mut data = std::ptr::null_mut();
            input.Map(0, None, Some(&mut data)).unwrap();
            let data: *mut u8 = data.cast();
            for (i, name) in names.iter().enumerate() {
                let mut words = [0u32; 16];
                words[12] = 0xAB00_0000 | i as u32;
                words[13] = 0xF100_0000;
                (words[14], words[15]) = (*name as u32, (*name >> 32) as u32);
                data.add(src + 64 * i).cast::<[u32; 16]>().write(words);
            }
            data.add(first).cast::<[[u64; 2]; 2]>().write(table);
            data.add(beside).cast::<[u32; 4]>().write(copies);
            write(data.add(second), &late);
            write(data.add(none), &[]);
            let allocator: ID3D12CommandAllocator = device.CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_COMPUTE).unwrap();
            let list: ID3D12GraphicsCommandList =
                device.CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_COMPUTE, &allocator, None).unwrap();
            let (at, to) = (input.GetGPUVirtualAddress(), out.GetGPUVirtualAddress());
            list.SetComputeRootSignature(&pass.root);
            list.SetPipelineState(&pass.pso);
            let constants = [COUNT as u32, table.len() as u32, 0, 0];
            list.SetComputeRoot32BitConstants(0, 4, constants.as_ptr().cast(), 0);
            for (i, part) in [src, first, beside, lates].into_iter().enumerate() {
                list.SetComputeRootShaderResourceView(1 + i as u32, at + part as u64);
            }
            for (i, part) in [0, misses, array].into_iter().enumerate() {
                list.SetComputeRootUnorderedAccessView(5 + i as u32, to + part);
            }
            list.Dispatch(1, 1, 1);
            list.ResourceBarrier(&[transition(&out, D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_SOURCE)]);
            list.CopyResource(&back, &out);
            list.Close().unwrap();
            let queue: ID3D12CommandQueue = device
                .CreateCommandQueue(&D3D12_COMMAND_QUEUE_DESC { Type: D3D12_COMMAND_LIST_TYPE_COMPUTE, ..Default::default() })
                .unwrap();
            queue.ExecuteCommandLists(&[Some(windows::core::Interface::cast(&list).unwrap())]);
            let fence: ID3D12Fence = device.CreateFence(0, D3D12_FENCE_FLAG_NONE).unwrap();
            queue.Signal(&fence, 1).unwrap();
            // (no event: returns once it is reached)
            fence.SetEventOnCompletion(1, windows::Win32::Foundation::HANDLE::default()).unwrap();
            let mut data = std::ptr::null_mut();
            back.Map(0, None, Some(&mut data)).unwrap();
            let words = std::slice::from_raw_parts(data.cast::<u32>(), bytes as usize / 4);
            let given: [(u32, u64, u32); COUNT] = std::array::from_fn(|i| {
                let w = &words[16 * i..];
                assert_eq!((w[12] & 0xFF_FFFF, w[13]), (i as u32, 0x0100_0000), "the rest of instance {i}");
                (w[12] >> 24, u64::from(w[14]) | u64::from(w[15]) << 32, words[array as usize / 4 + i])
            });
            (given, words[misses as usize / 4])
        };
        let left_out = (0, 0, NONE);
        let named_none = (0xAB, 0, NONE);
        // As the table made at the translation knows them: two bottom levels are not there, one of
        // them because its build was translated later.
        let (given, missed) = run(none);
        assert_eq!(given, [(0xAB, host + 1, 11), (0xAB, host + 2, 12), left_out, left_out, named_none]);
        assert_eq!(missed, 2);
        let (given, missed) = run(second);
        assert_eq!(given, [(0xAB, host + 1, 11), (0xAB, host + 0x20, 22), (0xAB, host + 0x30, 33), left_out, named_none]);
        assert_eq!(missed, 1);
    }

    /// Filled once, in the form the card reads, and what it names is held from then on.
    #[test]
    fn a_table_is_filled_once_and_holds_what_it_names() {
        let Some(device) = warp_device() else {
            eprintln!("no WARP device: the late table is not checked");
            return;
        };
        let resource = warp_buffer_of(&device, 256).expect("a WARP buffer");
        let g = |gpu| Arc::new(Generation { allocation: 1, build: 1, list: 1, data: structure(&resource, gpu, false) });
        let mut memory = [u64::MAX; 8];
        let data = memory.as_mut_ptr().cast();
        // SAFETY: room for two entries.
        unsafe { write(data, &[]) };
        let late = Late { data, filled: std::sync::Once::new(), held: OnceLock::new() };
        let (a, b) = (g(0x10), g(0x20));
        late.fill(|| vec![(0x100, a.clone()), (0x200, b.clone())]);
        late.fill(|| panic!("the card may be reading it"));
        let none = u64::from(NONE);
        assert_eq!(memory, [2, 0, 0x100, 0x10, none, 0x200, 0x20, none]);
        assert_eq!((Arc::strong_count(&a), Arc::strong_count(&b)), (2, 2));
        drop(late);
        assert_eq!((Arc::strong_count(&a), Arc::strong_count(&b)), (1, 1));
    }
}
