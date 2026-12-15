//! Totals since the start of the shortcuts LarpRTX inherits from LarpCity
//! (LarpRTX), said with every frame-rate line so a run's last line is the
//! whole run's count, for a reviewer to check each one never fired:
//!
//! - draws, mesh dispatches and dispatches not run on the host
//!   (`crate::draw`: no host pipeline, among others), and indirect
//!   executions dropped (`crate::list`);
//! - presents that waited for the presenting queue's waits to be met
//!   (`crate::queue`: none is passed unmet), and the longest such wait;
//! - mesh dispatches with indirect arguments that could not run, and mesh
//!   dispatches cut to D3D12's group limits (`crate::list`, `crate::draw`);
//! - ray tracing: instances naming no host structure (given mask 0),
//!   structure builds refused, and copies refused for want of room;
//! - translated loops stopped by the iteration limit, counted only where
//!   `LARP_LOOP_REPORT` is on (`crate::loopreport`): the count needs the
//!   shaders translated with it.
//!
//! Each count is an atomic add on a path that is not taken in a normal
//! frame: nothing is measured or sent, and the line is in the log only
//! where logging is on.

use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

/// Draws, mesh dispatches and dispatches not run, since the start.
static DRAWS: AtomicU64 = AtomicU64::new(0);
/// Indirect executions dropped, since the start.
static INDIRECT: AtomicU64 = AtomicU64::new(0);
/// Presents that waited for the presenting queue's fences or memory values.
pub(crate) static PRESENT_WAITED: AtomicU64 = AtomicU64::new(0);
/// The longest such wait, microseconds.
pub(crate) static PRESENT_WAITED_US: AtomicU64 = AtomicU64::new(0);
/// `DispatchMeshX` with indirect arguments that could not run, dropped.
pub(crate) static MESH_INDIRECT: AtomicU64 = AtomicU64::new(0);
/// Mesh dispatches cut to D3D12's limits (65,535 groups a dimension, 2^22
/// in all).
pub(crate) static MESH_CUT: AtomicU64 = AtomicU64::new(0);

/// Indirect records (draws, dispatches, mesh dispatches) whose counts the
/// clamp changed: emptied or bounded, by the record or the list's budget
/// (`crate::indirect`, noted on the card, read a run late).
pub(crate) static CLAMP_CHANGED: AtomicU64 = AtomicU64::new(0);
/// Runs of a list that spent all of its indirect budget (their later
/// records ran empty).
pub(crate) static BUDGET_FULL: AtomicU64 = AtomicU64::new(0);

/// Ray-tracing structure builds refused (`crate::rt`'s `Refusal`: a
/// format, an alignment, no host copy, ...): rays miss what they hold.
pub(crate) static RT_REFUSED: AtomicU64 = AtomicU64::new(0);
/// Positions or instance arrays refused for want of room: their
/// structures go unbuilt.
pub(crate) static RT_NO_ROOM: AtomicU64 = AtomicU64::new(0);

/// Adds what the frame-rate line took since the last one.
pub(crate) fn add_dropped(draws: u64, indirect: u64) {
    DRAWS.fetch_add(draws, Relaxed);
    INDIRECT.fetch_add(indirect, Relaxed);
}

/// The line, with the loop report's totals when it is on.
pub(crate) fn line() {
    let loops = match crate::loopreport::totals() {
        Some((loops, programs)) => format!("{loops} (in {programs} programs)"),
        None => "not counted (LARP_LOOP_REPORT=1 counts them)".to_owned(),
    };
    // The limit itself: 0 is none (LarpRTX's default: no loop can be stopped).
    let limit = match larp_shader::emit::loop_limit() {
        larp_shader::emit::NO_LOOP_LIMIT => "0 (none: no loop is cut)".to_owned(),
        larp_shader::emit::PER_STAGE_LOOP_LIMITS => "per stage (128 pixel, 256 vertex or mesh, 4096 compute)".to_owned(),
        n => n.to_string(),
    };
    tracing::info!(
        "shortcuts since the start: draws and dispatches not run {}, indirect executions dropped {}; presents that \
         waited for their queue's waits {} (longest {:.1} ms; none is run past unmet); mesh dispatches: indirect ones not run {}, ones cut to D3D12's group \
         limits {}; indirect records whose counts the clamp changed {}, list runs out of indirect \
         budget {}; ray tracing: instances naming no host structure (rays pass them) {}, structure builds refused {}, \
         refused for want of room {}; loop limit {limit}, loops stopped by it {loops}",
        DRAWS.load(Relaxed),
        INDIRECT.load(Relaxed),
        PRESENT_WAITED.load(Relaxed),
        PRESENT_WAITED_US.load(Relaxed) as f64 / 1000.0,
        MESH_INDIRECT.load(Relaxed),
        MESH_CUT.load(Relaxed),
        CLAMP_CHANGED.load(Relaxed),
        BUDGET_FULL.load(Relaxed),
        crate::rt::instances_without_structure().map_or_else(|| "not running".to_owned(), |n| n.to_string()),
        RT_REFUSED.load(Relaxed),
        RT_NO_ROOM.load(Relaxed),
    );
}
