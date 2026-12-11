# LarpRTX: how it differs from LarpCity

LarpRTX (`larp-rtx`) is a personal fork of [LarpCity](https://github.com/larpcity/larp), tuned for
NVIDIA RTX cards with ray tracing on. It is **LarpCity v1.3.0** plus the changes below,
and nothing else: every other file is upstream's. It contains no game files, code or
assets, and is GPL-3.0-or-later like upstream (see [LICENSE](LICENSE)).

[README.md](README.md) is LarpRTX's own; the guides in `docs\` are upstream's, updated where
LarpRTX differs.

## Changes on top of v1.3.0

| # | Change | Where it comes from | What it is for |
|---|---|---|---|
| 1 | **Mesh-shader stale user data fix** | Upstream PR [#2811](https://github.com/larpcity/larp/pull/2811) (by cafeoh), merged to upstream `main` after v1.3.0 was cut; cherry-picked | NVIDIA's driver could hand mesh-shader pixel programs stale constant data, which showed as black, flickering or missing textures (upstream issue #433). In our runs this fixed the texture loss. |
| 2 | **Loose memory windows kept clear of GPU-owned buffers** | Upstream PR [#392](https://github.com/larpcity/larp/pull/392) (by Lakanya), open upstream when taken; its three commits cherry-picked | The 4 MiB write-combined windows over title memory could overlap buffers the GPU owns, so the title read stale bytes there (`larp_gpu::regions` errors). Targets the title-code crash in upstream issue #2568. |
| 3 | **Review fixes for #2** | This fork | The taken-range lookups are skipped unless the owned table's fast snapshot says a GPU-owned buffer could be in range, so most windows and copies never read the map; the clamp walks down past pool ranges to the nearest GPU-owned one; the window is clamped with one map read. New unit test. |
| 4 | **Float shortcut: exact min/max** (`LARP_HOST_FLOAT` bit 0) | This fork | The native `FMax`/`FMin` shortcut dropped the console's `-0 < +0` ordering, so `max(-0, +0)` could give `-0`. It now uses the native instruction only where that can't change the result (a constant side), and the full form otherwise. |
| 5 | **Float shortcut: f16 rounding by the adder** (`LARP_HOST_FLOAT` bit 3) | This fork | Rounds f32 to f16 with the f32 adder: bit for bit the same as the integer form, at under half its instructions. |
| 6 | **All four float shortcuts on by default on NVIDIA** | This fork | Upstream has them off unless `LARP_HOST_FLOAT` is set. Here they are on (`15`) on NVIDIA cards; `LARP_HOST_FLOAT=0` turns them off. Each one gives the same bits as the full form, which GPU tests check on the card and on WARP (signed zeros, subnormals, infinities and NaN included), so they change cost, not results. AMD and Intel are unaffected. |
| 7 | **Logging off by default** | This fork | A release build makes no log line, writes no `crashes.log`, and starts no stall-observer thread unless `LARP_LOG` asks for logging. The packages' launcher writes no `logs\play.log` unless `options.ini` says `log = on`. LarpCity itself sends nothing over the network; the game's own connections stay blocked as upstream blocks them. |
| 8 | **NVIDIA, performance and fix changes from LarpCity 1.3.1** (v0.2.0) | Upstream commits in the v1.3.1 pre-release (rc.4), cherry-picked one by one; see the list below | The fixes and speed-ups that matter on an RTX card, without the rest of 1.3.1. In our runs this version plays at the same frame rate as v0.1.0 with less CPU time per frame, and the occasional leaf and foliage glitches have not come back. |
| 9 | **Input, settings, weather and launcher features from LarpCity 1.3.1** (v0.2.1) | Upstream commits in the v1.3.1 pre-release (rc.4), cherry-picked one by one; see the list below | The 1.3.1 changes left out of v0.2.0 that players see: input fixes, new `F10` settings, the opt-in weather fix, and the CLI and launcher additions. |
| 10 | **No frame generation** (v0.2.1) | This fork | DLSS, FSR, DittoSR and MVFG frame generation, the Streamline path and the MFG Unlocker loader are removed, with their `F10` rows, settings, variables, advice and strings. Nothing of them runs or is loaded, and no option turns them on. Generated frames add latency and don't make the game respond faster; see [README.md](README.md#raw-performance-not-generated-frames). The FULL package leaves out `nvngx_dlssg.dll` and `amd_fidelityfx_framegeneration_dx12.dll`. |
| 11 | **`user.env` and `user.ps1` in the launcher** (v0.2.1) | This fork, after the behaviour LarpCity 1.3.1's launcher documents | `Larp\user.env` (one `NAME=value` per line) is read after `options.ini`, then `Larp\user.ps1` runs if present: your own variables, kept across updates. |
| 12 | **LarpRTX naming** (v0.2.1) | This fork | The `F10` menu title and its "Default (LarpRTX)" label in every language, the window caption, the startup log line, the settings export, and the launcher say LarpRTX. File and variable names are unchanged. |

Changes 1, 2, 8 and 9 are upstream work; credit for them belongs to their authors.

## What v0.2.0 takes from LarpCity 1.3.1

Taken (upstream PR numbers where the commit names one):

- **Leaves and foliage:** f16 interpolation keeps its destination and modifiers (#4584);
  retired staged descriptors are cleared before their slots are reused (#5145).
- **Speed:** CFG simplification in the shader optimizer (#3758); float phis and bitcast
  selects folded (#3883); a faster rule evaluator in the translator; pipeline workers no
  longer compile the same new shader twice (#4434); the title's fence spin waits on the
  address instead (#4477); published heap spans cached (#4178); mip upload retirement
  deduplicated (#5399); the RT counts buffer in VRAM; fog worklists bounded to the visible
  grid; untouched recycled command lists not cleared again; compact pixel exports through
  the native colour mask.
- **NVIDIA and ray tracing:** the tiled shadow programs translate exactly on 32-lane
  hosts (#432); the NVIDIA profile is looked up by executable path (#4313); negative ray
  TMin clamped (#3586); acceleration-structure updates checked for compatibility, with
  barriers between overlapping builds in a batch (#5464).
- **Stability:** idle LDS reads guarded in water culling and plane shots; bounded reads
  for the decoration blur; typed buffer formats checked against the host (#4179); pipeline
  cache writes synced and empty entries refused (#4355); modules identified by content in
  the warm manifest (#3062); a stale heap span snapshot released (#4726); shadow fixes
  (#5122, #5470); write-combined heap locks (#5466); unaligned stream bytecode (#5473);
  DirectStorage fixes (#3292, #4014, #5356, #5461) with unknown free space treated
  conservatively (#5065); loader cache aging (#4362); the alias pool's page count (#4585);
  rectangle vertex f16 rounding (#5323); out-of-range VALU destinations refused (#4293);
  `LARP_CARD_TIMES=0` read as off (#5283).

Left out of v0.2.0, and taken in v0.2.1 (below): the input, settings, weather and launcher
features. Still left out: frame generation (see change 10); AMD- and Wine-only work; the
once-a-minute session report and #4650, which builds on it; CI and tools.

## What v0.2.1 takes from LarpCity 1.3.1

Taken, in upstream's order (upstream PR numbers where the commit names one):

- **Input:** keyboard driving switched live from the menu, with no restart asked; a
  DualSense trigger reads fully pressed at 95%, with or without resistance; `F10` released
  with a stick held; mouse buttons on movement keys no longer fire their default pad button;
  every keyboard and mouse press delivered through hitches, a press into another device's
  hold absorbed; Alt system chords guarded and the camera hand-off smoothed; with both
  puzzle drags held the mouse moves the stick pressed last; the launcher's camera default
  kept on an `F10` reset; Tab + Q switches the item wheel's panel; Classic PC Ctrl is B in
  non-gameplay vehicle cameras; prompts follow the last device used with
  `LARP_PROMPTS=auto` (#3135) and their cached icons switch with it (#5365); B labelled
  Reload / Crouch / Back in the controls menu (#4845); configurable right-stick keyboard
  bindings in `F10` (#5471); `LARP_HAPTICS_GAIN_DB` clamped as the `F10` row (#3658);
  `LARP_DS_LIGHTBAR` a colour only as six hex digits (#5355); F7 left to the first-person
  switch in diagnostics builds (#4824).
- **Settings:** field of view for third and first person, on foot and in a vehicle;
  vignette, film grain, lens flares, HDR and motion blur switches in `F10` and
  `settings.ini`; optional recommended settings for this PC; 3840x1200 ultrawide and the
  cinematic bars across native ultrawide output (#1266); the frame cap paces by the value
  held after a live change (#3556); the selected tab stays solid on a see-through menu
  (#3016); the `F10` list keeps its place when moving back up; `settings.ini` values keep a
  `#` or `;` inside them and quoted values read back; a blank start variable leaves the
  choice to `F10` (#5152); the world LOD hold follows live edits; ray-traced local shadows
  apply at the next start (#5260); the title's own value of every option logged at the first
  apply (#4406); unusable variable values name the values taken (#5303); title quality
  values 4 and 5 named and title defaults translated (#5393); the Controls tab named from a
  translation (#5326); the export note's path shortened by columns (#5324); start reasons
  translated.
- **Weather (game build 1.0.2.1, off by default):** one verified hook for the title's stuck
  weather, as the `F10` **Weather fix** row and `LARP_WEATHER_FIX=1`, and an opt-in season
  that follows the story chapters.
- **Launcher, CLI and tools:** folder variables drop cmd's quotes; a bare title file name
  resolves to the current folder; `larp config` shows the title's save paths (#4221);
  `larp startup-report` reads startup timings from `play.log` (#4897) and keeps Intel CPU
  names (#5162); `larp recommend` reads the shader heap as the start does; `zip-logs` takes
  `controls.ini` from the settings folder and the pipeline notes from the folder `larp run`
  uses (#5140); `user.env` documented (#5062; the launcher itself is change 11); the warm
  manifest kept when larp's own folders move; an empty or relative `LOCALAPPDATA` ignored
  (#5313); copied sprites given ids no character of the movie has (#5339).

Two more were needed by these and taken with them: the warm manifest's folder list (for the
manifest fix) and the gfx sprite ids change (for #5339). One was not taken: the `LARP_LOG`
trim, which this fork's logging already does.

## Logging when you need it

Set `log = on` in `options.ini` (the packages' launcher then sets `LARP_LOG=info` and
writes `logs\play.log`), or set `LARP_LOG` yourself when starting
`bin\larp.exe`. Leave it `off` for play.

## Packages

Each release has two zips, laid out as LarpCity's:

- **`larp-rtx-vX.Y.Z-windows-FULL.zip`**: a new install. A `Larp` folder with everything,
  including the SDK files LarpCity ships (DLSS, FSR, the D3D12 Agility SDK, the Visual C++
  runtime), taken unchanged from LarpCity v1.3.0's own FULL package, less the two frame
  generation DLLs (from v0.2.1).
- **`larp-rtx-vX.Y.Z-windows-UPDATE.zip`**: an update over an existing LarpCity or
  larp-rtx v1.3.0-based `Larp` folder. Extract it into the folder that *contains* `Larp`.
  It leaves `data\`, `cache\`, `game-dir.txt`, `options.ini`, `controls.ini`, `user.env` and
  `user.ps1` alone.

To build from source instead, see [README.md](README.md#building-from-source).

## Status

This is a working copy for one person's testing, not a LarpCity release. Over several
hours of play with fixes 1 and 2 the texture loss has not come back, and neither has the
crash so far. A rarer case of #2's errors still shows up now and then: a GPU-owned buffer
taken inside a window made earlier, which the clamp at window creation can't see. The
float shortcuts pass their GPU tests and have run in game, the four together for several
sessions. v0.2.0's 1.3.1 changes ran for 40 minutes at the same frame rate as v0.1.0
(32.4 fps median on an RTX 4070 at 1080p, DLSS Ultra Quality, ray tracing on) with no
errors and no leaf glitches. v0.2.1 builds and passes the workspace tests; it has not been played yet.
