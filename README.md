# LarpRTX

**LarpRTX** (`larp-rtx`) is a fork of LarpCity's `larp`, the
compatibility layer that runs an Xbox Series title natively on Windows from files you supply. It
is tuned for one target: **NVIDIA RTX cards with ray tracing on**, and its goal is hardware
compatibility and real performance gains.

- It is **not an official LarpCity build**. Please report its problems here, not to LarpCity.
- **This repository contains no game files, code or assets.** You need your own copy of the
  game. It is not affiliated with or endorsed by the game's developer or publisher.
- GPL-3.0-or-later, like LarpCity. See [LICENSE](LICENSE).

[FORK.md](FORK.md) lists every difference from LarpCity, change by change.

---

## Raw performance, not generated frames

LarpRTX has **no frame generation**, and won't have it in future versions either. No DLSS frame
generation, FSR frame generation, DittoSR or MVFG generators, no Streamline, no MFG Unlocker
loader, and no option for any of them in the `F10` menu.

Why:

- **Generated frames are not performance.** The game simulates and responds at the rate it
  renders. A generated frame is an in-between picture: the counter goes up, but the game
  doesn't react any faster.
- **They cost latency.** To interpolate, the real frame has to be held back until the next one
  exists. In our own testing, frame generation added latency you could feel. At this game's
  base frame rate (usually 25 to 40 fps, limited by the processor) that delay is large.
- **They cost picture quality.** Interpolated frames smear the HUD, subtitles and fast motion,
  and needed workarounds (a copy of the frame without its interface) on every frame.
- **The code had a price even when switched off.** Hooks at device creation, at every present,
  on swap chain resize, in Reflex, and a check before every draw. Taking it out removed about
  9,800 lines from the layer.

The work goes into the frames the game actually makes instead: cheaper shader translation, fewer
CPU stalls, less time per frame. DLSS **Super Resolution** (upscaling), FSR and DittoSR upscaling,
sharpening and **NVIDIA Reflex** all stay: they make real frames cheaper or reach the screen
sooner.

---

## What LarpRTX changes

| | |
|---|---|
| **Base** | LarpCity `main` at `9f279271` (2026-12-14, v1.4-rc.1 plus 46 commits), which includes everything earlier LarpRTX versions took from the 1.3.1 pre-release. |
| **Update check (v0.4.0)** | At each start the launcher looks for a newer LarpRTX release and asks whether to install it (`update_check` in `options.ini`: `ask`, `notify`, `auto` or `off`; `update.cmd` on demand). It installs only a zip whose SHA-256 matches GitHub's, backs up what it replaces to `update-backup\`, and never touches your saves, cache or settings. |
| **Ray tracing and streaming fixes (v0.4.0)** | Ray-tracing structures kept until their rebuild has run (device-removed errors), compacted prebuilt structures (less video memory), a leak that pushed memory windows into system memory fixed, a one-second streaming stall fixed, no `clzero` exceptions on Intel, no background throttling. See [FORK.md](FORK.md), changes 26 to 38. |
| **Fewer shader sync points on NVIDIA, on by default** | Upstream PR #772 (opt-in there): removes group barriers and repeated shared-memory writes that the console's 64-lane shaders need and a 32-lane card does not. Same picture; lighting about 0.6 ms a frame cheaper. `LARP_W32_BARRIER_OPT=0` turns it off. |
| **Fewer shortcuts (v0.3.2, v0.3.3)** | Shader loops have no iteration limit, so fire and smoke loops are never cut short (`LARP_SHADER_LOOP_LIMIT=stage` for LarpCity's limits); helper lanes no longer loop forever near fires (no more 4 fps around molotovs); a present waits for unfinished work instead of forcing it through; mesh dispatches run in full; ray-tracing misses and every remaining shortcut are counted in the log. See [FORK.md](FORK.md), changes 20 to 25. |
| **NVIDIA float shortcuts, on by default** | Three exact shortcuts in the shader translator (a fourth, bit 3, on request) (same bits as the full form, checked by GPU tests). `LARP_HOST_FLOAT=0` turns them off. AMD and Intel are unaffected. |
| **Texture and stability fixes** | The memory-window fix (upstream #392) (stale bytes, title-code crashes), with our review fixes. |
| **Upstream performance PRs, opt-in** | Batched BC mip detiling (#5479, `LARP_GPU_DETILE`), tile-by-tile alias copies (#5693, `LARP_ALIAS_TILED`), submit ahead (#5706, `LARP_SUBMIT_AHEAD`) and deferred lists (#3863, `LARP_DEFER_LISTS`) and targeted barriers (#3569, `LARP_TARGETED_BARRIERS`), each off until set to `1`; shared RT structure buffers held once (#6124). |
| **A/B switches** | `LARP_RT_FAST_TRACE=1` (fast-trace RT structures, from vodka) and `LARP_SEND_AS_PREPARED=0` (turns off upstream's split submissions): each can be tried alone. See [FORK.md](FORK.md). |
| **No frame generation** | See above. |
| **No logging unless you ask** | A release build writes no log, no `crashes.log` and starts no stall-watcher thread. Turn it on only when something needs looking into (see [Logging](#logging)). |
| **LarpRTX naming** | The `F10` menu, window title, log and launcher say LarpRTX. The program and its files keep their names: `larp.exe`, the `Larp\` folder, `settings.ini` and every `LARP_*` variable. |

Measured on an RTX 4070 (12 GB) with a Ryzen 7 7800X3D, 1080p, DLSS Ultra Quality, ray tracing on:
On the v1.3.0 base, v0.2.0 ran 40 minutes at a 32.4 fps median and 28.2 fps at the 95th percentile, the same frame
rate as v0.1.0 with less CPU time per frame (4.2 ms preparing). v0.3.0, on LarpCity main, drove the same route at
33 to 35 fps median over four sessions (v0.2.1: 34.2), with 2.5 to 3.1 ms preparing instead of 3.8: the same frame
rate, which the GPU sets, with less CPU time per frame. v0.3.1 (a visual stability hotfix on LarpCity main
of 2026-12-13) drove it at 34.2 fps median with fewer dips: 29.7 fps at the 5th percentile against 27.6, and 2.9 ms
preparing against 3.3. The card is about 96% busy there, so the frame rate stays where the GPU sets it.
v0.4.0 ran at 33.7 fps against v0.3.3's 34.0 on the same save and spot: the same, for the same reason.

---

## From LarpCity 1.3.1 (now in the base)

These came to LarpRTX v0.2.1 from the 1.3.1 pre-release and are part of LarpCity main now; credit belongs to their LarpCity authors.

- **Input:** keyboard-driving switch takes effect live; configurable right-stick keyboard keys in
  `F10`; every keyboard and mouse press arrives through hitches; DualSense triggers read fully
  pressed at 95%; button prompts follow the last device used (`LARP_PROMPTS=auto`); `F10` closes
  with a stick held; Alt chords guarded; Tab + Q at the item wheel; Classic PC Ctrl as B in
  vehicle cameras; light bar and haptics-gain checks.
- **Settings (`F10` and `settings.ini`):** field of view for third and first person, on foot and in
  a vehicle; switches for vignette, film grain, lens flares, HDR and motion blur; optional
  **recommended settings for this PC**; frame-rate cap changes pace correctly live; the list keeps
  its place when scrolling; `settings.ini` values may hold `#`, `;` and quotes; 3840x1200
  ultrawide, with the cinematic bars across ultrawide output.
- **Weather (game build 1.0.2.1, off by default):** the `F10` **Weather fix** row
  (`LARP_WEATHER_FIX=1`) puts right stuck weather, and an opt-in season that follows the story
  chapters.
- **Launcher and tools:** `Larp\user.env` (`NAME=value` lines) and `Larp\user.ps1` for your own
  overrides, kept across updates; folder variables accept cmd's quotes; `larp config` shows the
  save paths; `larp startup-report` reads startup timings from `play.log`; `larp recommend`;
  `zip-logs` collects `controls.ini` and the pipeline notes from the right folders.

---

## Install

Download from [**Releases**](https://github.com/cixxwastaken/larp-rtx/releases/latest). Take the
`windows-FULL` or `windows-UPDATE` zip, not "Source code".

**New install (`larp-rtx-vX.Y.Z-windows-FULL.zip`)**

1. Extract it anywhere. You get a complete `Larp\` folder.
2. Run `configure.cmd` and pick your unpacked game folder (the one with
   `game_scarlett_master.exe` and the `.rpf` files).
3. NVIDIA, once: raise the driver's shader heap. Open **Windows PowerShell as Administrator** in
   the `Larp` folder and run `.\bin\larp.exe nv-profile --mb 2048` (`--mb 1024` on 8 to 10 GB
   cards).
4. Laptops: in **Windows Settings > System > Display > Graphics**, set `Larp\bin\larp.exe` to
   **High performance**.
5. Start `series-s.cmd` (8 to 12 GB cards) or `series-x.cmd` (16 GB and up). The first start
   translates every shader (10 to 30 minutes, with a counter at the top of the window); input
   waits until it finishes.

Bringing saves over from another folder: `update-from-old-folder.cmd`.

**Updating from v0.4.0 on:** the launcher asks at start when a newer release is out (Enter
installs it, `n` starts the installed version), or run `update.cmd`. Updating by hand with the
UPDATE zip still works.

**Update (`larp-rtx-vX.Y.Z-windows-UPDATE.zip`)**

Extract it into the folder that *contains* `Larp`. It replaces `bin\larp.exe`, the replacement
shaders, `bin\launch.ps1` and the updater, and leaves `data\`, `cache\`, `game-dir.txt`, `options.ini`,
`controls.ini`, `user.env` and `user.ps1` alone. Over a pre-0.2.1 install, the frame generation
DLLs (`bin\dlss\nvngx_dlssg.dll`, `bin\fsr\amd_fidelityfx_framegeneration_dx12.dll`) stay
behind unused; deleting them is safe.

---

## Settings

- **`F10`** opens the settings menu over the game: upscaler and mode, sharpening, Reflex, HDR,
  field of view, screen effects, texture detail, controls and more. Most changes apply live and
  are kept in `data\`. Recommended settings for this PC are offered there too.
- **`F9`** shows the performance panel (frame rate, frame time, 1% low, card memory).
- **`options.ini`** (read at each launch): `frame_rate` (30, 40 or 60), `stream_budget`
  (`default` or MB), `log` (`off` or `on`) and `update_check` (`ask`, `notify`, `auto` or `off`).
- **`user.env`** beside `options.ini`: any `LARP_*` variable, one `NAME=value` per line. Every
  variable is listed in [docs/environment-variables.md](docs/environment-variables.md).

For an RTX card with ray tracing on we play with DLSS Ultra Quality: on this game the
upscaler mode barely moves the frame rate (the processor is the limit), so the sharpest mode
costs little. [docs/recommended-settings.md](docs/recommended-settings.md) has the per-card table.

---

## Logging

Off by default, so nothing runs in the background that you didn't ask for. LarpRTX itself sends
nothing over the network, and the game's own connections stay blocked as in LarpCity.

To look into a problem, set `log = on` in `options.ini`. The launcher then writes
`logs\play.log`. Set it back to `off` for play. To package logs for a report:

```powershell
& "C:\path\to\Larp\bin\larp.exe" zip-logs
```

Check the zip for personal information before sharing it (common profile paths are masked).

For security issues, do **not** open a public issue with exploit details; see **[SECURITY.md](SECURITY.md)** for the private reporting path and download verification.

---

## Benchmarking with VIrage

[VIrage](https://github.com/VIrage-bench/VIrage) flies the same camera routes on every run and keeps the
results. It starts `larp.exe` itself, not through `series-x.cmd`, so LarpRTX notices a VIrage run and puts in
what the launcher would: **60 fps**, **no mods** (VIrage allows no other script hook or trainer in a run), and
**the package's own shader cache** (`<LarpRTX>\cache`). It also keeps VIrage's end-of-run close from forcing
Safe Mode on the next start. A variable you set yourself (`LARP_FRAME_RATE`, `LARP_NO_MODS`, or VIrage's
`--cache`) still wins.

1. **Play LarpRTX once through `series-x.cmd`** until you are in the world. The first start translates the
   shaders into `<LarpRTX>\cache`; a VIrage run on a cold cache translates them during the measured flight,
   stutters, and Windows Defender's scanning of the new files can get the run marked `contaminated`.
2. Run VIrage with your LarpRTX settings (PowerShell, in VIrage's folder):

   ```powershell
   .\virage.exe --track virage-reference `
       --executable 'C:\Games\Larp\bin\larp.exe' `
       --game 'D:\Game\game_scarlett_master.exe' `
       --title-settings 'C:\Games\Larp\data\7952987A'
   ```

   Without `--title-settings` the run uses the game's own defaults (4K, no upscaler), not yours.
3. Compare runs only with the same VIrage version, track, settings and LarpRTX version.

**Windows Defender.** VIrage marks a run `contaminated` when other programs use more than 15% of the CPU
during the capture, and Defender scanning newly written shader files is enough for that. LarpRTX has no fix
of its own for this beyond using your warm cache (step 1), which writes few new files. If runs still come out
`contaminated` with `MsMpEng` at the top of `load.jsonl`, exclude **only the cache folder** (shader data, no
programs): Windows Security → Virus & threat protection → Manage settings → Exclusions → Add or remove
exclusions → Add an exclusion → Folder → `<LarpRTX>\cache`. The optional
`2b-Optional-Defender-Exclusion-RunAsAdmin.bat` covers only `cache\pipelines`, not the shaders beside it.
Excluding a folder means Defender no longer checks files there; remove the exclusion the same way.

If a run fails, set `$env:LARP_LOG = 'info'` in the same PowerShell window, run it again, and send the run
folder from `runs\` (`run.json`, `victory.log`) with your Windows version, GPU and driver.

---

## Troubleshooting

| Symptom | What to do |
|---|---|
| `exit -2005270523` (`0x887A0005`, device removed) after loading | Run `nv-profile --mb 2048` (or `1024`) as above. On 8 to 12 GB cards use `series-s.cmd`, and try `stream_budget = 2500` in `options.ini`. |
| `exit -1073740791` (`WaterTarget: no host copy`) | Wrong GPU or out of video memory: set `larp.exe` to High performance (laptops), use `series-s.cmd`, try `stream_budget = 2000`. |
| `Error: no replacement shaders` | `larp.exe` was run outside the package. Keep it in `Larp\bin\` beside `shader-replace\`, and start with `series-s.cmd` / `series-x.cmd`. |
| No input at start | Wait for the shader counter to finish. For DualSense, close Steam and DS4Windows. |

More in [docs/troubleshooting-and-crashes.md](docs/troubleshooting-and-crashes.md). Issues go to
[this repository's Issues](https://github.com/cixxwastaken/larp-rtx/issues), with the `zip-logs`
archive, your GPU, driver, CPU and launcher.

---

## Documentation

The guides in `docs\` are LarpCity's, updated where LarpRTX differs.

| Guide | What it covers |
|---|---|
| [Setup, quick start & save migration](docs/setup-and-quickstart.md) | Folder layout, `nv-profile`, `series-s` vs `series-x`, laptops, moving saves |
| [Recommended settings](docs/recommended-settings.md) | What the recommendation proposes per card, and why |
| [Troubleshooting, exit codes & crash offsets](docs/troubleshooting-and-crashes.md) | Common exit codes and fixes |
| [Controls, mouse & keyboard, DualSense & mods](docs/controls-and-input.md) | Raw mouse input, key bindings, [`controls.example.ini`](docs/controls.example.ini), DualSense, `mods\` |
| [Environment variables & CLI](docs/environment-variables.md) | Every `larp.exe` command and `LARP_*` switch |
| [FAQ](docs/faq.md) | Community questions |

---

## Building from source

Requirements: Windows 10/11 x64, Rust through rustup (the version pinned in `rust-toolchain.toml`), Visual Studio 2022 C++ Build Tools and the
Windows 10/11 SDK (`dxc.exe`).

```powershell
cargo test --workspace
cargo build --release -p larp
```

This makes `target\release\larp.exe` and compiles the replacement shaders into
`target\shader-replace\`. Copy `larp.exe` into a FULL package's `Larp\bin\` to run it with the
SDK files the package carries (DLSS, FSR, the D3D12 Agility SDK and the Visual C++ runtime are not
in this repository). Debugging switches are compiled in only with `--features diagnostics`.

### Building for a CPU without AVX-512

rustc targets generic x86-64 by default. If your build picks up host-native codegen instead — for example `$env:RUSTFLAGS = '-C target-cpu=native'`, or the same in a user-level `.cargo\config.toml` — the `.exe` uses every instruction of the CPU that builds it. Built that way on a CPU with AVX-512 (Ryzen 7000 and newer, Intel 11th-gen desktop), it stops on an AVX2-only CPU with `0xC000001D` (invalid instruction) before it writes a log. Pin the AVX2 baseline when the build must also start on those CPUs:

```powershell
$previous = $env:RUSTFLAGS
$env:RUSTFLAGS = "$previous -C target-cpu=x86-64-v3"
cargo build --release -p larp
$env:RUSTFLAGS = $previous
```

Cargo reads `CARGO_ENCODED_RUSTFLAGS` in preference to `RUSTFLAGS`, so if you already set it, append the flag there instead. Each Cargo-encoded argument is separated by the unit separator `0x1f` (`[char]0x1f` in PowerShell), and `-C` and its value are two arguments:

```powershell
$sep = [char]0x1f
$baseline = "-C${sep}target-cpu=x86-64-v3"
$previousEncoded = $env:CARGO_ENCODED_RUSTFLAGS
$env:CARGO_ENCODED_RUSTFLAGS =
    if ($previousEncoded) { "$previousEncoded$sep$baseline" } else { $baseline }
cargo build --release -p larp
$env:CARGO_ENCODED_RUSTFLAGS = $previousEncoded
```

`x86-64-v3` is a stricter baseline than AVX2 alone: rustc enables BMI1, F16C, LZCNT, MOVBE, POPCNT, CMPXCHG16B, XSAVE and the SSE4.x family on top of AVX2, BMI2 and FMA ([the full baseline](https://en.wikipedia.org/wiki/X86-64#Microarchitecture_levels)). Every Intel CPU from Haswell (2013) and every AMD CPU from Excavator (2015) has the whole baseline. Changing the rustc flags changes Cargo's fingerprints, so the next build without them recompiles the workspace.

One consequence of setting either variable (the manual recipes above and the script below all do): Cargo gives `CARGO_ENCODED_RUSTFLAGS` precedence over `RUSTFLAGS`, and either over `build.rustflags` set in a config file. While one of the variables is set, rustflags from config files — this repo's `.cargo\config.toml` or a user-level one, including linker arguments and `--cfg` flags — therefore do not reach rustc for those builds. Flags already in the variables themselves are preserved (the baseline is appended to them) and both variables are restored afterwards; a flag that lives only in a config file must be moved into `RUSTFLAGS` (or the encoded variable) for such a build, or it applies again only from the next build without them.

Target overrides in those variables do not combine cleanly with the appended baseline. A `-C target-feature` that enables a feature above x86-64-v3 survives it — `rustc --print cfg -C target-feature=+avx512f -C target-cpu=x86-64-v3` still reports `avx512f` — so the artifact would require AVX-512 and stop with `0xC000001D` on CPUs without it, the very failure this section prevents. A negation (`-C target-feature=-avx2`) drops a baseline feature, and a caller `-C target-cpu` is replaced by the appended baseline. Remove target-feature and target-cpu overrides from the variables when the artifact must run on every v3 CPU.

`tools\build-windows-x86-64-v3.ps1` does the same for `larp.exe` and the diagnostics build, for Intel and AMD CPUs alike:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-windows-x86-64-v3.ps1
```

It writes `target\x86-64-v3\larp.exe` and `larp-diag.exe`, and keeps the caller's `RUSTFLAGS`. Copy them into `Larp\bin\`.

### Running a source build in place

`larp.exe` needs the [Visual C++ 2015-2022 x64 Redistributable](https://aka.ms/vs/17/release/vc_redist.x64.exe)
on a PC without the package's runtime files. With several checkouts, give each its own
`CARGO_TARGET_DIR`.

---

## Credits & license

LarpRTX is LarpCity's work with a few changes on top. Credit for everything else belongs to:

- **LarpCity** and its contributors and maintainers, including
  the authors of every 1.3.1 change taken here (see [FORK.md](FORK.md)).
- **CNF**, for the original `larp` (commit `1c2a608`, `GPL-3.0-or-later`).
- **[VIctory](https://github.com/Marvisak/VIctory)** by Marvisak and contributors (`GPL-3.0-or-later`).
- **[Darner](https://github.com/tyr0nsur/Darner)** and contributors (`GPL-3.0-or-later`): DualSense HID,
  button prompts, `nv-profile`, HDR10, exposure, phone audio, direct mouse camera.
- **[XCL](https://github.com/ivall/xcl)** by ivall and contributors (`GPL-2.0-only`), as a behavioural
  reference.

Licensed under **GPL-3.0-or-later**. See [LICENSE](LICENSE).
