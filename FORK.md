# LarpRTX: how it differs from LarpCity

LarpRTX (`larp-rtx`) is a personal fork of LarpCity, tuned for
NVIDIA RTX cards with ray tracing on. It is **LarpCity `main` at `9f279271` (2026-12-14, v1.4-rc.1 plus 46 commits)** plus the
changes below, and nothing else: every other file is upstream's. It contains no game files, code
or assets, and is GPL-3.0-or-later like upstream (see [LICENSE](LICENSE)).

[README.md](README.md) is LarpRTX's own; the guides in `docs\` are upstream's, updated where
LarpRTX differs.

Up to v0.2.1 LarpRTX was LarpCity v1.3.0 plus picks from the v1.3.1 pre-release (rc.4). Everything
it took from 1.3.1 (the mesh-shader stale-data fix #2811, the NVIDIA and speed work, the input,
settings, weather and launcher features, `user.env` in the launcher) is part of LarpCity `main`
now, so it comes with the base and is no longer listed here.

## Changes on top of LarpCity main

| # | Change | Where it comes from | What it is for |
|---|---|---|---|
| 1 | **Loose memory windows kept clear of GPU-owned buffers** | Upstream PR #392 (by Lakanya), still open upstream; its three commits cherry-picked | The 4 MiB write-combined windows over title memory could overlap buffers the GPU owns, so the title read stale bytes there (`larp_gpu::regions` errors). Targets the title-code crash in upstream issue #2568. |
| 2 | **Review fixes for #1** | This fork | The taken-range lookups are skipped unless the owned table's fast snapshot says a GPU-owned buffer could be in range; the clamp walks down past pool ranges to the nearest GPU-owned one; the window is clamped with one map read. New unit test. |
| 3 | **Float shortcut: exact min/max** (`LARP_HOST_FLOAT` bit 0) | This fork, on top of upstream's own exact cases | Where upstream's cases don't already prove the result (equal sides, a non-zero constant, both sides non-negative), the native `FMax`/`FMin` is used only with a constant side, so the console's `-0 < +0` ordering always holds. |
| 4 | **Float shortcut: f16 rounding by the adder** (`LARP_HOST_FLOAT` bit 3) | This fork | Rounds f32 to f16 toward zero with the f32 adder, bit for bit the same as the integer form. Round-to-nearest always keeps upstream's conversion-free form. Off by default (see 5). |
| 5 | **Float shortcuts 0 to 2 on by default on NVIDIA, all exact** | This fork | `7` on NVIDIA, as upstream, but with bit 0 exact; bit 3 only when asked (`15`), since on this base upstream's own rounding forms are shorter than the adder's; `LARP_HOST_FLOAT=0` turns them off. Each gives the same bits as the full form, which GPU tests check on the card and on WARP. AMD and Intel are unaffected. |
| 6 | **Logging off by default** | This fork | A release build makes no log line, writes no `crashes.log`, and starts no stall-observer thread unless `LARP_LOG` asks for logging. The packages' launcher writes no `logs\play.log` unless `options.ini` says `log = on`. |
| 7 | **No frame generation** | This fork | DLSS, FSR, DittoSR and MVFG frame generation, the Streamline path, the HUD-less copy, the MFG Unlocker loader and the OptiScaler/MFG Unlocker detection are removed, with their `F10` rows, settings, safe-mode overrides, overlay readout, variables, advice and strings. Nothing of them runs or is loaded, and no option turns them on. Reflex, Anti-Lag 2, upscaling and sharpening are unchanged. See [README.md](README.md#raw-performance-not-generated-frames). |
| 8 | **LarpRTX naming** | This fork | The `F10` menu title and its "Default (LarpRTX)" label in every language, the window caption, the startup log line, the settings export, and the launcher say LarpRTX. File and variable names are unchanged. |
| 9 | **Batched detiling of large streamed BC mips** (`LARP_GPU_DETILE`, off by default) | Upstream PR #5479, open upstream; ported | Fewer GPU passes when large compressed mips stream in. |
| 10 | **Alias pool host copies mapped tile by tile** (`LARP_ALIAS_TILED`, off by default) | Upstream PR #5693, open upstream; ported onto main's owned-copy routes | The alias pool's host copies follow the title's page mappings instead of whole ranges (less video memory). |
| 11 | **Submit ahead** (`LARP_SUBMIT_AHEAD`, off by default) | Upstream PR #5706, open upstream; ported | Host lists prepared and sent on the layer's thread instead of the title's. |
| 12 | **Deferred multi-threaded command lists** (`LARP_DEFER_LISTS`, off by default) | Upstream PR #3863, open upstream; ported without its frame generation part | Records command lists on worker threads. |
| 13 | **A/B switches** | This fork | `LARP_RT_FAST_TRACE` (top-level RT structures built for fast tracing, from vodka; off by default) and `LARP_SEND_AS_PREPARED` (upstream's send-as-prepared path, #3326: on as upstream ships it, `=0` turns it off). With #9 to #12, each can be tried alone, and none of them changes the pipeline cache's identity. |
| 14 | **Fat LTO, one codegen unit** | This fork | Release builds link the whole program at once. Slower to build. |
| 15 | **Targeted barriers** (`LARP_TARGETED_BARRIERS`, off by default) | Upstream PR #3569, open upstream; ported onto main, its barrier coalescing left out (main's own is stricter) | The layer's own copy waits and UAV barriers name their buffers instead of draining the GPU. |
| 16 | **Shared BLAS buffers held once** | Upstream PR #6124, now merged into LarpCity main (behaviour-identical, no switch) | Less CPU work each time the set of ray-tracing structures changes. |
| 17 | **Fewer shader sync points on NVIDIA** (`LARP_W32_BARRIER_OPT`, **on by default**; `0` turns it off) | Upstream PR #772, open and opt-in upstream; taken as is, default turned on here | On 32-lane cards, removes group barriers and repeated LDS writes the console's 64-lane shaders need but a 32-lane host does not. Measured: lighting 6.9 to 6.2 ms per frame, two heavy compute shaders about half their time; same picture. |
| 18 | **Masked-select elision** (`LARP_SHADER_OPT=1151`, off by default) | Upstream PR #3505, open upstream | Removes selects whose false value is never seen. No measurable gain on top of #772. |
| 19 | **16-bit loads without the straddle load** (`LARP_USHORT_MOD4`, off by default) | Upstream PR #5517, open upstream (always on there); behind a switch here | Skips the second dword of a 16-bit buffer access proven not to cross one. No measurable gain on top of #772. |
| 20 | **Shortcut counts in the log** | This fork (v0.3.2) | With logging on, each fps line is followed by `shortcuts since the start`: running totals of every shortcut LarpCity still takes (draws and dispatches not run, indirect executions dropped, presents that waited, mesh dispatches cut, indirect counts clamped, ray-tracing instances with no host structure and refused builds, loops stopped by the iteration limit). Expected to stay at 0; no cost with logging off. |
| 21 | **Present waits instead of forcing** | This fork (v0.3.2) | Upstream drained a queue past fence and memory-value waits nobody had met when the frame was presented. A present now waits for its queue's waits, as the console's does; after a second it says what each queue holds. No code runs work past an unmet wait. |
| 22 | **Shader loops: no iteration limit** (`LARP_SHADER_LOOP_LIMIT`, in every build) | This fork (v0.3.2; no limit since v0.3.3) | Upstream stops translated loops at 128 (pixel) or 256 (vertex, mesh) iterations, which cut the game's fire and smoke volume loops short in car pileups; v0.3.2 raised that to 4,096. Since v0.3.3 there is no limit: a loop ends only by its own test, as on the console, and the translator emits no counter, compare or abort for it. A count (e.g. `4096`) sets that limit in every stage for diagnosis; `stage` gives upstream's per-stage limits back. `LARP_LOOP_REPORT=1` (in release builds too) counts loops without stopping them. The opening cutscene, fires and car pileups have been played with no limit (see change 25). |
| 23 | **Mesh dispatches in full** | This fork (v0.3.2) | `DispatchMesh` runs every y and z group instead of x alone (a 0 in any dimension runs nothing), and indirect `DispatchMeshX` runs through ExecuteIndirect instead of being dropped. Not used by this game. |
| 24 | **Title-only quality values named in the log** | This fork (v0.3.2) | The settings line shows the game's own values as `custom (4)` / `special (5)`. |
| 25 | **Helper lanes read their own value from wave operations** | This fork (v0.3.3), extends LarpCity `9d5ce7a8` | In a pixel shader, helper lanes (extra pixels a GPU shades only for derivatives) get undefined results from wave min/max/and/or reductions and lane reads on NVIDIA. Some of the game's fire and scorch shaders loop until such a value matches, so a lone helper lane could loop forever: under a limit that cost about 113 ms a draw (4 fps near fires and molotovs), with none Windows reset the card. A helper lane now takes its own value, as LarpCity already does for `readfirstlane`; those draws take about 0.1 ms. |
| 26 | **Ray-tracing structures kept until their rebuild has run** | After clancy-larp `14b31330` | A top level rebuilt or replaced let go of the bottom levels it was built over as soon as the new build was recorded, while a list recorded earlier could still trace them (a page fault, device removed). They are now kept until the replacing build, and every submission before it, has run. `LARP_RT_PREP_BARRIER=1` adds Clancy's other half, a full barrier before our decode and instance passes (off by default, for corruption checks). |
| 27 | **Compacted prebuilt ray-tracing structures** (`LARP_RT_COMPACT_PREBUILT`, on by default; `0` turns it off) | After clancy-larp `1e5bc4b6`, `c479420c`; redesigned here after two reviews | The bottom levels the layer builds for rehydrates were kept at their uncompacted size (369 of 462 MB in Clancy's world run). Those the game does not update are now compacted on the card before the next top-level build, and a compacted structure is used only once its copy has run, so no list traces or rebuilds a range not yet written. Less video memory, which matters most on 12 GB cards. |
| 28 | **`clzero` loops without exceptions on Intel** (`LARP_ZERO_LOOPS`, on) | After clancy-larp `6b96c6f2` | On a processor without `clzero` (every Intel one) each of the game's zeroing loops raised an illegal-instruction exception, about 30,000 a second in the world. They now jump to a stub that zeroes the same memory with ordinary stores. Clancy measured about +9% fps and a 27% lower P99 at 720p on Intel. Nothing changes on AMD Zen, which has `clzero`. |
| 29 | **Recording threads raised by default** (`LARP_OPT_RECORD_PRIORITY`, on; `0` turns it off) | Upstream's switch, opt-in there; on by default here as in clancy-larp | The game's command-list recording threads run at the highest normal priority. LarpCity measured 2.3 ms less a frame on a Ryzen 7 3700X and more on 6 and 8 cores; on a GPU-bound RTX 4070 with a 7800X3D it changes nothing. |
| 30 | **Loose windows refused before they are made** | This fork, fixing upstream #6706 (in the base) | Upstream refused a window that meets a GPU-owned buffer only after counting and making it, then dropped it without giving its bytes back. About 1,000 such asks filled the 4 GiB window budget with nothing alive, and every later window went to system memory (read over PCIe) for the rest of the run. |
| 31 | **Store calls in the log** (`LARP_STORE_LOG=1`, off) | This fork | One log line per store call the game makes (what it asked, what it was told). For diagnosis; changes no answer. |
| 32 | **No EcoQoS throttling in the background** | This fork, idea from skuza-oss/vodka | Windows 11 slows a process whose window is not in front (low clocks or efficiency cores), and the audio crackled. The process now opts out, as it already kept its 1 ms timers. |
| 33 | **Streaming waits woken when a copy is given up** | LarpCity #6855, as clancy-larp `dfe0e1a1` describes it; written anew | A streamed piece's copy given up returned its upload room without waking the work waiting for it, which then slept a full second (a stutter); a submission also forgot the bytes of copies still being read. |
| 34 | **Ray binning counts with one `WaveMatch`** (replacement `6d7fe7745ab9c6d8`) | After clancy-larp `4ff0c31a` (Darner); written anew on our replacement | The ray-binning program's two per-bin counting loops (up to 4,096 passes each, with a cap) are one wave match each. Same counts, no cap. |
| 35 | **Direct dispatches split in every dimension** | After clancy-larp `84cb91f7` | A dispatch over 65,535 groups in y or z (undefined on the host: dropped or device removed) now runs in parts, as x already did. |
| 36 | **8 MiB of stack for pipeline workers on Windows** (`LARP_WORKER_STACK_MB`) | After clancy-larp `1f64afce` | The translator's recursion could overflow Windows' 2 MiB default on a large program. Reserved, committed only as used. |
| 37 | **Unused-stage root access denied on request** (`LARP_ROOT_DENY_UNUSED=1`, off on NVIDIA) | After clancy-larp `36fe69f1` | Upstream does it on AMD only; `1` does it on any card, for an NVIDIA A/B. |
| 38 | **Update check in the launcher** (`update_check` in `options.ini`: `ask` by default, `notify`, `auto`, `off`; `update.cmd`) | This fork | At each start the launcher asks GitHub's public API for this repository's newest release and compares it with `BUILD.txt`. On yes it downloads the release's UPDATE zip, installs it only if its SHA-256 matches GitHub's digest, saves every file it replaces under `update-backup\<old version>\`, and starts again from the new files. `data\`, `cache\`, `options.ini`, `controls.ini`, `user.env`, `user.ps1`, `game-dir.txt`, `mods\` and `logs\` are never touched. No network: one line, and the game starts as it is. |
| 39 | **VIrage benchmark runs set up like the launcher's** (`VIRAGE_FLIGHT` / `BENCHMARK_FRAME_FILE`, set by VIrage) | This fork | [VIrage](https://github.com/VIrage-bench/VIrage) starts `larp.exe` itself, without the launcher: runs held the title's 30 fps cap, would load the mods folders' mods beside `virage.dll`, translated shaders into a new cache beside the game folder, and left the crash marker (VIrage ends each run by terminating the process), so the next start came up in Safe Mode. In a VIrage run, `LARP_FRAME_RATE=60`, `LARP_NO_MODS=1` and `LARP_CACHE_DIR=<package>\cache` are put in where unset, and the crash marker is neither read nor armed. Outside VIrage nothing changes. README: "Benchmarking with VIrage". |
| 40 | **Windows Defender exclusion offered once** (`defender` in `options.ini`: `ask` by default, `off`) | This fork | Defender's real-time scanning of every shader file larp.exe writes and every game file it reads takes CPU from the game and got a VIrage run marked `contaminated`. With Defender on, the launcher asks once whether to add a process exclusion for `bin\larp.exe` (Defender skips the files larp.exe opens; other programs' use of them is still scanned), like the launcher's shader-heap question: one administrator prompt on yes, `defender-excluded.txt` / `defender-declined.txt` beside `options.ini` remember the answer. |

Changes 1, 9, 10, 11, 12 and 15 to 19 are upstream work, and 26 to 28 and 33 to 37 follow clancy-larp (ka1qux), much of it after upstream or Darner; credit for them belongs to their authors.

## Left out on purpose

- Upstream PRs #3859 (heap feed), #4037 (pipeline make/samplers) and #5691 (card memory figures): taken on the v1.3.0 base, but `main` has rewritten the code they change (main's heap feed coalescing, pipeline creation and memory-pressure work), so they don't apply.
- Upstream PRs #5692, #5707 and #5646: they need upstream infrastructure that isn't merged.
- vodka's async compute queue: the host doesn't type its lists for a compute queue yet.
- Anything that generates frames (see change 7).

## Logging when you need it

Set `log = on` in `options.ini` (the packages' launcher then sets `LARP_LOG=info` and
writes `logs\play.log`), or set `LARP_LOG` yourself when starting
`bin\larp.exe`. Leave it `off` for play.

## Packages

Each release has two zips, laid out as LarpCity's:

- **`larp-rtx-vX.Y.Z-windows-FULL.zip`**: a new install. A `Larp` folder with everything,
  including the SDK files LarpCity ships (DLSS, FSR, the D3D12 Agility SDK, the Visual C++
  runtime), taken unchanged from LarpCity's own FULL package, less the two frame
  generation DLLs.
- **`larp-rtx-vX.Y.Z-windows-UPDATE.zip`**: an update over an existing LarpCity or
  larp-rtx `Larp` folder. Extract it into the folder that *contains* `Larp`.
  It leaves `data\`, `cache\`, `game-dir.txt`, `options.ini`, `controls.ini`, `user.env` and
  `user.ps1` alone.
- From v0.4.0 the launcher can fetch and install the UPDATE zip itself (change 38); `update.cmd`
  does it on demand.

To build from source instead, see [README.md](README.md#building-from-source).

## Status

This is a working copy for one person's testing, not a LarpCity release. Over several
hours of play the texture loss (fixed by #2811, now in the base) has not come back, and with #1
neither has the crash so far;
a rarer case of its errors still shows up now and then (a GPU-owned buffer taken inside a
window made earlier). The float shortcuts pass their GPU tests and have run in game for several
sessions. On the v1.3.0 base, v0.2.0 ran 40 minutes at a 32.4 fps median (RTX 4070, 1080p,
DLSS Ultra Quality, ray tracing on). v0.3.0, the first on LarpCity main, has been played in four
sessions on the same route: 33 to 35 fps median with 2.5 to 3.1 ms of CPU preparing per frame
(v0.2.1: 34.2 fps, 3.8 ms), no errors. `LARP_RT_FAST_TRACE=1` showed no gain there (33.1 fps over
17 minutes), so it stays off. v0.3.2 removes four shortcuts and counts the rest (changes 20 to 23): in
four verification runs at the new loop limit (three on Series X, one on Series S, two of them car pileups) every
count stayed at 0 and no loop ran past 511 iterations. v0.3.3 removes the loop limit and fixes the
helper-lane loop that removing it uncovered (changes 22 and 25): an hour of play with fires and
molotovs, and a cold-cache run through the opening cutscene into the open world (33.6 to 50.8 fps
a minute), ran with no limit, no hang, and every count at 0. v0.4.0 moves the base to LarpCity
`main` `9f279271` and adds changes 26 to 38. Against v0.3.3 on the same save and spot (RTX 4070,
1080p, DLSS Ultra Quality, about 9,000 draws a frame) it ran at 33.7 fps against 34.0, the card
96 to 97% busy in both: the GPU sets the frame rate there, so the CPU-side changes don't show; the
card stood idle between lists about 0.4 ms a frame less.

## Possible future experiments

- Upstream PR #2890 (draft): HLSL replacements for two clustered deferred lighting pixel shaders (standard PBR `1cd9bc634417a981`, sheen/fuzz `78a7a69c077ecfdc`). Its author reports +1.1% native fps and 19% / 49% less GPU time on those passes. Not taken yet: still a draft, and replacement shaders need a visual check.
