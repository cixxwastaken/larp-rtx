//! What rays find, on the software adapter. The title's lists are translated side by side, so
//! these are submitted in another order than they were recorded in, to either queue: a ray finds
//! what the card built ahead of it, whatever its list knew.
//!
//! Adapted from Bedrock (GPL-3.0-or-later, `crates/larp-gpu/src/rt/order_tests.rs`).

use std::cell::RefCell;

use windows::Win32::Graphics::Direct3D12::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_R32G32B32_FLOAT, DXGI_FORMAT_UNKNOWN};
use windows::core::Interface;

use super::{
    Job, ListAccess, NEXT_BUILD, Ready, block, committed, current, map_read, missed, owed, placed, prebuild, record_jobs,
    show, size_job, structure,
};
use crate::host::{Host, HostList, fed_prelude_tests, transition};
use crate::hostmem::Pool;

/// `order_test.hlsl`: one ray, through the triangle of [`Card::bottom`].
const RAY: &[u8] = include_bytes!("order_test.dxil");

/// How the ray ended, and the ID of the instance it hit.
type Found = [u32; 2];
const NOTHING: Found = [0, 0];

/// Whether this is the process of its own that the test `name` runs in: the host, the records and
/// the counts are the process's. Else runs it there.
fn alone(name: &str) -> bool {
    alone_with(name, &[])
}

/// As [`alone`], with these environment variables set.
fn alone_with(name: &str, set: &[(&str, &str)]) -> bool {
    const CHILD: &str = "LARP_TEST_RT_ORDER";
    if std::env::var_os(CHILD).is_some_and(|test| test == name) {
        return true;
    }
    let mut test = std::process::Command::new(std::env::current_exe().unwrap());
    test.args(["--exact", &format!("rt::order_tests::{name}"), "--nocapture"]).env(CHILD, name);
    for switch in ["LARP_RT", "LARP_DROP_UNBUILT_RT", "LARP_RT_ORDER"] {
        test.env_remove(switch);
    }
    test.envs(set.iter().copied());
    let status = test.status().unwrap();
    assert!(status.success(), "{status}");
    false
}

/// The software adapter, with what the lists need for as long as they may run.
struct Card {
    host: &'static Host,
    ready: &'static Ready,
    /// The ray's pipeline, its structure at an address or in a slot of the view heap.
    ray: [(ID3D12RootSignature, ID3D12PipelineState); 2],
    kept: RefCell<Vec<ID3D12Resource>>,
}

/// A list that sends the ray, and where it says what that found.
struct Traced {
    list: HostList,
    back: ID3D12Resource,
}

impl Traced {
    /// Once the list has run.
    fn found(&self) -> Found {
        let mut data = std::ptr::null_mut();
        // SAFETY: a read-back buffer of more than that many bytes, which nothing writes now.
        unsafe {
            self.back.Map(0, None, Some(&mut data)).unwrap();
            let found = data.cast::<Found>().read_unaligned();
            self.back.Unmap(0, None);
            found
        }
    }
}

impl Card {
    /// `None`, said, where the adapter lacks what this needs.
    fn new() -> Option<Card> {
        let host = fed_prelude_tests::warp_host()?;
        crate::bvh::hooked_for_test();
        let Some(ready) = super::ready() else {
            eprintln!("the software adapter has no ray queries: what rays find is not checked");
            return None;
        };
        let range = D3D12_DESCRIPTOR_RANGE {
            RangeType: D3D12_DESCRIPTOR_RANGE_TYPE_SRV,
            NumDescriptors: 1,
            ..Default::default()
        };
        let slot = D3D12_ROOT_PARAMETER {
            ParameterType: D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE,
            Anonymous: D3D12_ROOT_PARAMETER_0 {
                DescriptorTable: D3D12_ROOT_DESCRIPTOR_TABLE { NumDescriptorRanges: 1, pDescriptorRanges: &range },
            },
            ShaderVisibility: D3D12_SHADER_VISIBILITY_ALL,
        };
        let address = crate::host::root_param_descriptor(D3D12_ROOT_PARAMETER_TYPE_SRV, 0);
        // (the runtime reads it by words)
        let code: Vec<u32> = RAY.chunks_exact(4).map(|b| u32::from_le_bytes(b.try_into().unwrap())).collect();
        let ray = [address, slot].map(|scene| {
            let out = crate::host::root_param_descriptor(D3D12_ROOT_PARAMETER_TYPE_UAV, 0);
            let root = crate::host::root_signature_from_params(&host.device, &[scene, out]).unwrap();
            // SAFETY: the code and the root signature live through the call, which keeps what it needs.
            let pso = unsafe {
                host.device.CreateComputePipelineState(&D3D12_COMPUTE_PIPELINE_STATE_DESC {
                    pRootSignature: std::mem::transmute_copy(&root),
                    CS: D3D12_SHADER_BYTECODE { pShaderBytecode: code.as_ptr().cast(), BytecodeLength: RAY.len() },
                    ..Default::default()
                })
            };
            (root, pso.unwrap())
        });
        Some(Card { host, ready, ray, kept: RefCell::default() })
    }

    /// The address of `words` in memory the card reads.
    fn upload(&self, words: &[u32]) -> u64 {
        let bytes = size_of_val(words);
        let (buffer, at) = self.host.upload_buffer(Pool::Bind, bytes as u64).unwrap();
        // SAFETY: the mapping of a live buffer of that many bytes.
        let gpu = unsafe {
            std::ptr::copy_nonoverlapping(words.as_ptr().cast::<u8>(), at, bytes);
            buffer.GetGPUVirtualAddress()
        };
        self.kept.borrow_mut().push(buffer);
        gpu
    }

    /// A top level's block, as the title makes it: of the size it is told for so many instances.
    fn title(&self) -> u64 {
        // (a top level, no flags, its instances, given as an array, at an address)
        let inputs = [0u32, 0, 64, 0, 0x1000, 0];
        let [size, ..] = prebuild(inputs.as_ptr() as u64, 0).unwrap();
        block(size, |_| panic!("no buffer for a block"))
    }

    /// A prebuilt bottom level at the title's address `name`: a triangle in the way of the ray.
    fn bottom(&self, name: u64) -> Job {
        let corners = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0].map(f32::to_bits);
        let mut job = Job::new(name, false, D3D12_RAYTRACING_ACCELERATION_STRUCTURE_BUILD_FLAG_PREFER_FAST_TRACE.0 as u32, 1);
        job.geometries.push(D3D12_RAYTRACING_GEOMETRY_DESC {
            Type: D3D12_RAYTRACING_GEOMETRY_TYPE_TRIANGLES,
            Flags: D3D12_RAYTRACING_GEOMETRY_FLAG_OPAQUE,
            Anonymous: D3D12_RAYTRACING_GEOMETRY_DESC_0 {
                Triangles: D3D12_RAYTRACING_GEOMETRY_TRIANGLES_DESC {
                    IndexFormat: DXGI_FORMAT_UNKNOWN,
                    VertexFormat: DXGI_FORMAT_R32G32B32_FLOAT,
                    VertexCount: 3,
                    VertexBuffer: D3D12_GPU_VIRTUAL_ADDRESS_AND_STRIDE {
                        StartAddress: self.upload(&corners),
                        StrideInBytes: 12,
                    },
                    ..Default::default()
                },
            },
        });
        size_job(self.ready, &mut job);
        job
    }

    /// A top level at `title` of an instance of each of `names`, the first the nearest, with IDs
    /// from 1.
    fn top(&self, title: u64, names: &[u64]) -> Job {
        let instances: Vec<u32> = (names.iter().enumerate())
            .flat_map(|(i, &name)| {
                let rows = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, i as f32].map(f32::to_bits);
                rows.into_iter().chain([(i as u32 + 1) | 0xFF00_0000, 0, name as u32, (name >> 32) as u32])
            })
            .collect();
        let mut job = Job::new(title, true, 0, names.len() as u32);
        job.instances = Some((self.upload(&instances), 0));
        size_job(self.ready, &mut job);
        job.placement = placed(title, job.info.ResultDataMaxSizeInBytes, true, "a test's build").expect("a place");
        job
    }

    /// The list of a call that builds `job`, translated now.
    fn builds(&self, job: Job) -> HostList {
        let list = self.host.new_list().unwrap();
        list.note_gpu_work();
        let prebuilt = !job.top;
        let dest = job.dest;
        let before = current(dest).map(|s| s.build);
        record_jobs(self.ready, &list, vec![job], prebuilt, &[]);
        assert_ne!(current(dest).map(|s| s.build), before, "the build is recorded");
        list.close();
        list
    }

    /// A list that sends the ray into the top level at `title`, translated now.
    fn traces(&self, title: u64, compute: bool) -> Traced {
        self.sends(compute, |list, card| {
            let (scene, _) = structure(card, Some(title), "a test's", 0).expect("a top level");
            assert_eq!(scene, title, "the address the title names, whatever is known of it");
            // SAFETY: an open list with the ray's root signature, and a structure's address.
            unsafe { list.SetComputeRootShaderResourceView(0, scene) };
        })
    }

    fn sends(&self, compute: bool, scene: impl FnOnce(&ID3D12GraphicsCommandList, &HostList)) -> Traced {
        self.sends_with(0, compute, scene)
    }

    /// `way`: which of [`Card::ray`]; `scene` binds the structure.
    fn sends_with(
        &self, way: usize, compute: bool, scene: impl FnOnce(&ID3D12GraphicsCommandList, &HostList),
    ) -> Traced {
        const BYTES: u64 = 256;
        let list = self.host.new_list_for(compute).unwrap();
        let out = committed(BYTES, D3D12_RESOURCE_STATE_UNORDERED_ACCESS, "a test's result").unwrap();
        let back = self.host.read_back_buffer(Pool::ReadBack, BYTES).unwrap();
        list.note_gpu_work();
        let (root, pso) = &self.ray[way];
        // SAFETY: an open list; `out` lives as long as the card, `back` as long as the result.
        unsafe {
            list.list.SetComputeRootSignature(root);
            list.list.SetPipelineState(pso);
            scene(&list.list, &list);
            list.list.SetComputeRootUnorderedAccessView(1, out.GetGPUVirtualAddress());
            list.list.Dispatch(1, 1, 1);
            let (written, read) = (D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_SOURCE);
            list.list.ResourceBarrier(&[transition(&out, written, read)]);
            list.list.CopyBufferRegion(&back, 0, &out, 0, BYTES);
        }
        list.close();
        self.kept.borrow_mut().push(out);
        Traced { list, back }
    }

    /// Submits `lists` in that order, and waits.
    fn runs(&self, lists: &[&HostList]) {
        self.host.execute(lists);
        self.checked();
    }

    fn runs_on_compute(&self, list: &HostList) {
        fed_prelude_tests::execute_on_compute(self.host, list);
        self.checked();
    }

    fn checked(&self) {
        assert_eq!(self.host.log_messages(), None);
        // SAFETY: a plain query.
        unsafe { self.host.device.GetDeviceRemovedReason() }.expect("the device");
    }
}

#[test]
fn rays_find_what_the_card_built_ahead_of_them() {
    if !alone("rays_find_what_the_card_built_ahead_of_them") {
        return;
    }
    let Some(card) = Card::new() else { return };
    // Where the title's prebuilt bottom levels lie, in streamed memory.
    let [known, late] = [0, 1].map(|i| 0x7A5E_F000_0000u64 + i * 0x1000);
    card.runs(&[&card.builds(card.bottom(known))]);

    // Translated ahead of the list that builds what it traces, submitted behind it.
    let title = card.title();
    let traced = card.traces(title, false);
    let built = card.builds(card.top(title, &[known]));
    card.runs(&[&built, &traced.list]);
    assert_eq!(traced.found(), [1, 1], "the build is ahead in the card's order");

    // The title itself sends rays ahead of its first build: they find a structure with nothing in
    // it, and those behind the build what it built.
    let title = card.title();
    let [ahead, behind] = [(); 2].map(|()| card.traces(title, false));
    let built = card.builds(card.top(title, &[known]));
    card.runs(&[&ahead.list, &built, &behind.list]);
    assert_eq!([ahead.found(), behind.found()], [NOTHING, [1, 1]]);

    // As much on the compute queue, the first to name the block, with the build on the other.
    let title = card.title();
    let [ahead, behind] = [(); 2].map(|()| card.traces(title, true));
    let built = card.builds(card.top(title, &[known]));
    card.runs_on_compute(&ahead.list);
    card.runs(&[&built]);
    card.runs_on_compute(&behind.list);
    assert_eq!([ahead.found(), behind.found()], [NOTHING, [1, 1]]);

    // The bottom level is built by a list translated after the top level's, submitted ahead of it.
    let title = card.title();
    let traced = card.traces(title, false);
    let top = card.builds(card.top(title, &[late]));
    let bottom = card.builds(card.bottom(late));
    card.runs(&[&bottom, &top, &traced.list]);
    assert_eq!(traced.found(), [1, 1], "the instance has the bottom level built ahead of it");

    // A program that takes the structure from the view heap.
    let title = card.title();
    // SAFETY: a heap of one slot, which lives until its lists have run.
    let (heap, at, slot) = unsafe {
        let heap: ID3D12DescriptorHeap = card
            .host
            .device
            .CreateDescriptorHeap(&D3D12_DESCRIPTOR_HEAP_DESC {
                Type: D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV,
                NumDescriptors: 1,
                Flags: D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE,
                NodeMask: 0,
            })
            .unwrap();
        let (at, slot) = (heap.GetCPUDescriptorHandleForHeapStart(), heap.GetGPUDescriptorHandleForHeapStart());
        (heap, at, slot)
    };
    show(1, title, at).expect("the slot shows a structure");
    let [ahead, behind] = [(); 2].map(|()| {
        // SAFETY: an open list with the root signature that has the table.
        card.sends_with(1, false, |list, _| unsafe {
            list.SetDescriptorHeaps(&[Some(heap.clone())]);
            list.SetComputeRootDescriptorTable(0, slot);
        })
    });
    let built = card.builds(card.top(title, &[known]));
    card.runs(&[&ahead.list, &built, &behind.list]);
    assert_eq!([ahead.found(), behind.found()], [NOTHING, [1, 1]], "the slot is not made again for the build");

    // What was lost, then: six dispatches whose lists knew of no build, of which the title put two
    // ahead of it itself; five blocks. (The slot's two are not bound by [`structure`].)
    assert_eq!(missed::instances(card.ready), 0);
    assert_eq!([missed::EMPTY, missed::DROPPED, missed::WALKS].map(missed::total), [0; 3]);
    assert_eq!([missed::AHEAD, missed::EARLY, missed::FRESH, missed::LATE].map(missed::total), [6, 2, 5, 1]);

    // A build that is refused leaves the last top level standing, not a bottom level.
    super::discard(title);
    super::discard_previous(title, current(title).as_ref());
    super::discard(late);
    assert!(current(title).is_some() && current(late).is_none());
    let traced = card.traces(title, false);
    card.runs(&[&traced.list]);
    assert_eq!(traced.found(), [1, 1]);
    let layer = card.host.device.cast::<ID3D12InfoQueue>().is_ok();
    eprintln!("what rays find: checked on the software adapter, Direct3D's own checks on: {layer}");
}

/// A build there is no way to make for now comes back with all it is made from, and is made of that
/// once there is one.
#[test]
fn a_build_that_is_refused_comes_back_whole() {
    if !alone("a_build_that_is_refused_comes_back_whole") {
        return;
    }
    let Some(card) = Card::new() else { return };
    let [name, other] = [0, 1].map(|i| 0x7A5E_F000_0000u64 + i * 0x1000);
    // A copy on a list that was not submitted is still to read what stands there.
    let before = card.builds(card.bottom(name));
    let first = current(name).map(|s| s.build);
    let mut reads = ListAccess::new(u64::MAX);
    assert!(!reads.copy(name, &map_read().as_ref().unwrap()[&name], other), "its writer was not submitted");
    drop(reads);
    card.runs(&[&before]);
    let mut reads = ListAccess::new(u64::MAX);
    assert!(reads.copy(name, &map_read().as_ref().unwrap()[&name], other));
    let list = card.host.new_list().unwrap();
    list.note_gpu_work();
    let refused = record_jobs(card.ready, &list, vec![card.bottom(name)], true, &[]).refused;
    assert_eq!(refused.iter().map(|job| (job.dest, job.geometries.len())).collect::<Vec<_>>(), [(name, 1)]);
    assert_eq!(current(name).map(|s| s.build), first, "what the copy is to read stands");
    drop(reads);
    assert!(record_jobs(card.ready, &list, refused, true, &[]).refused.is_empty());
    assert_ne!(current(name).map(|s| s.build), first);
    list.close();
    let title = card.title();
    let traced = card.traces(title, false);
    let top = card.builds(card.top(title, &[name]));
    card.runs(&[&list, &top, &traced.list]);
    assert_eq!(traced.found(), [1, 1], "made from what it came back with");
}

/// The title refits a bottom level that is not there (its compacting copy was refused): it is built
/// in full, on scratch of the layer's, since the title gave it a refit's. Its rays find it, and its
/// next refit is one. A build in full that the title gave too little is refused as before.
#[test]
fn a_refit_of_nothing_is_built_on_the_layers_scratch() {
    if !alone("a_refit_of_nothing_is_built_on_the_layers_scratch") {
        return;
    }
    let Some(card) = Card::new() else { return };
    let [name, other] = [0, 1].map(|i| 0x7A5E_F000_0000u64 + i * 0x1000);
    let scratch = committed(1 << 16, D3D12_RESOURCE_STATE_UNORDERED_ACCESS, "a test's scratch").unwrap();
    // SAFETY: a live buffer.
    let gpu = unsafe { scratch.GetGPUVirtualAddress() };
    let asks = |name: u64, flags: u32, at: u64, range: u64| {
        let mut job = card.bottom(name);
        job.flags |= super::ALLOW_UPDATE | flags;
        size_job(card.ready, &mut job);
        job.scratch = Some((at, range, scratch.clone()));
        job
    };
    let list = card.host.new_list().unwrap();
    list.note_gpu_work();
    let records = |job: Job| {
        let dest = job.dest;
        let before = current(dest).map(|s| s.build);
        record_jobs(card.ready, &list, vec![job], false, &[]);
        current(dest).map(|s| s.build) != before
    };
    assert!(!records(asks(other, 0, gpu, 0)), "a build in full with too little");
    assert!(!records(asks(name, super::PERFORM_UPDATE, gpu + 1, 0)), "scratch at no place for it");
    assert!(records(asks(name, super::PERFORM_UPDATE, gpu, 0)), "a refit of nothing");
    assert_eq!(missed::total(missed::WHOLE), 1);
    assert!(records(asks(name, super::PERFORM_UPDATE, gpu, 1 << 16)), "a refit of that");
    assert_eq!(missed::total(missed::WHOLE), 1);
    list.close();
    let title = card.title();
    let traced = card.traces(title, false);
    let top = card.builds(card.top(title, &[name]));
    card.runs(&[&list, &top, &traced.list]);
    assert_eq!(traced.found(), [1, 1]);
}

/// The title copies a bottom level there was no room for, before it was made: it is made where the copy
/// goes. (No title's list is recorded here, so it is refused again: it is kept for that place.)
#[test]
fn what_is_still_to_be_made_follows_the_titles_copy() {
    if !alone("what_is_still_to_be_made_follows_the_titles_copy") {
        return;
    }
    let Some(card) = Card::new() else { return };
    let [source, dest] = [0, 1].map(|i| 0x7A5E_F000_0000u64 + i * 0x1000);
    let copied = |from, to| owed::copied(card.ready, 0, from, to);
    let since = NEXT_BUILD.load(std::sync::atomic::Ordering::Relaxed);
    owed::keep(vec![owed::Refused { job: card.bottom(source), inputs: Vec::new() }], true, since);
    assert_eq!(missed::total(missed::PUT_OFF), 1);
    assert_eq!(copied(dest, source), None, "none is owed there");
    assert_eq!(copied(source, dest), Some(false));
    assert_eq!(copied(source, dest), None, "nor there by now");
    assert_eq!(copied(dest, source), Some(false));
    // Something else stands there since: the copy is of that.
    card.runs(&[&card.builds(card.bottom(source))]);
    assert_eq!(copied(source, dest), None);
    // Given back, there is nothing to be made.
    let since = NEXT_BUILD.load(std::sync::atomic::Ordering::Relaxed);
    owed::keep(vec![owed::Refused { job: card.bottom(dest), inputs: Vec::new() }], true, since);
    super::released(dest as usize, 0x1000);
    assert_eq!(copied(dest, source), None);
    assert_eq!(missed::total(missed::AGAIN), 0);
}

/// The software adapter under the rules of a Radeon.
fn radeon() -> Option<Card> {
    let policy = crate::vendor::radeon_for_test();
    let asked_to_run = std::env::var("LARP_DROP_UNBUILT_RT").is_ok_and(|v| v == "0");
    assert_eq!((policy.drop_unbuilt_rt, policy.drop_lost_rays), (!asked_to_run, !asked_to_run));
    Card::new()
}

/// A Radeon goes without a dispatch whose list knows of no build, until one is known to run it.
#[test]
fn a_radeon_goes_without_a_dispatch_ahead_of_its_build() {
    if !alone("a_radeon_goes_without_a_dispatch_ahead_of_its_build") {
        return;
    }
    let Some(card) = radeon() else { return };
    let title = card.title();
    let list = card.host.new_list().unwrap();
    assert_eq!(structure(&list, Some(title), "a test's", 0), None);
    assert_eq!((missed::total(missed::DROPPED), missed::total(missed::AHEAD)), (1, 0));
}

/// Asked to, it traces what the card has built by then as any other.
#[test]
fn a_radeon_asked_to_traces_what_is_built_ahead() {
    if !alone_with("a_radeon_asked_to_traces_what_is_built_ahead", &[("LARP_DROP_UNBUILT_RT", "0")]) {
        return;
    }
    let Some(card) = radeon() else { return };
    let name = 0x7A5E_F000_0000;
    card.runs(&[&card.builds(card.bottom(name))]);
    let title = card.title();
    let traced = card.traces(title, false);
    let built = card.builds(card.top(title, &[name]));
    card.runs(&[&built, &traced.list]);
    assert_eq!(traced.found(), [1, 1]);
    assert_eq!(missed::total(missed::DROPPED), 0);
}

/// What was wrong, still to be had for comparison: the same lists as in
/// [`rays_find_what_the_card_built_ahead_of_them`] trace the layer's empty structure.
#[test]
fn without_the_cards_order_rays_miss_what_was_built_ahead() {
    if !alone_with("without_the_cards_order_rays_miss_what_was_built_ahead", &[("LARP_RT_ORDER", "0")]) {
        return;
    }
    let Some(card) = Card::new() else { return };
    let name = 0x7A5E_F000_0000;
    card.runs(&[&card.builds(card.bottom(name))]);
    let title = card.title();
    let traced = card.sends(false, |list, card| {
        let (scene, _) = structure(card, Some(title), "a test's", 0).expect("a top level");
        assert_ne!(scene, title);
        // SAFETY: an open list with the ray's root signature, and a structure's address.
        unsafe { list.SetComputeRootShaderResourceView(0, scene) };
    });
    let built = card.builds(card.top(title, &[name]));
    card.runs(&[&built, &traced.list]);
    assert_eq!(traced.found(), NOTHING);
    assert_eq!(missed::total(missed::EMPTY), 1);
}

/// With rays turned off, or the order left aside, there is only the layer's empty structure to give in
/// place of the title's. A Radeon hung as it traced that: it goes without the dispatch, any other card
/// has the empty one.
#[test]
fn a_radeon_is_not_given_the_layers_empty_structure() {
    for (switch, value) in [("LARP_RT", "off"), ("LARP_RT_ORDER", "0")] {
        if !alone_with("a_radeon_is_not_given_the_layers_empty_structure", &[(switch, value)]) {
            continue;
        }
        let Some(card) = radeon() else { return };
        let title = card.title();
        let list = card.host.new_list().unwrap();
        assert_eq!(structure(&list, Some(title), "a test's", 0), None);
        assert_eq!(missed::total(missed::DROPPED), 1);
        // (A view that names none has nothing on the console either.)
        assert_eq!(structure(&list, None, "a test's", 0).map(|b| b.0), Some(card.ready.empty_gpu));
        return;
    }
}
