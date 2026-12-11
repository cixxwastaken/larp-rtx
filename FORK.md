# larp-rtx: how it differs from LarpCity

`larp-rtx` is a personal fork of [LarpCity](https://github.com/larpcity/larp), tuned for
NVIDIA RTX cards with ray tracing on. It is **LarpCity v1.3.0** plus the changes below,
and nothing else: every other file is upstream's. It contains no game files, code or
assets, and is GPL-3.0-or-later like upstream (see [LICENSE](LICENSE)).

Upstream's own README, build steps and documentation apply, except where this file says
otherwise.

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

Changes 1, 2 and 8 are upstream work; credit for them belongs to their authors.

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

Left out: the input, settings, weather, frame-generation and launcher features; AMD- and
Wine-only work; the once-a-minute session report and #4650, which builds on it; docs,
CI and tools.

## Logging when you need it

Set `log = on` in `options.ini` (the packages' launcher then sets `LARP_LOG=info` and
writes `logs\play.log`, as LarpCity does), or set `LARP_LOG` yourself when starting
`bin\larp.exe`. Leave it `off` for play.

## Packages

Each release has two zips, laid out as LarpCity's:

- **`larp-rtx-vX.Y.Z-windows-FULL.zip`**: a new install. A `Larp` folder with everything,
  including the SDK files LarpCity ships (DLSS, FSR, the D3D12 Agility SDK, the Visual C++
  runtime), taken unchanged from LarpCity v1.3.0's own FULL package.
- **`larp-rtx-vX.Y.Z-windows-UPDATE.zip`**: an update over an existing LarpCity or
  larp-rtx v1.3.0-based `Larp` folder. Extract it into the folder that *contains* `Larp`.
  It leaves `data\`, `cache\`, `game-dir.txt`, `options.ini` and `controls.ini` alone.

To build from source instead, follow upstream's README.

## Status

This is a working copy for one person's testing, not a LarpCity release. Over several
hours of play with fixes 1 and 2 the texture loss has not come back, and neither has the
crash so far. A rarer case of #2's errors still shows up now and then: a GPU-owned buffer
taken inside a window made earlier, which the clamp at window creation can't see. The
float shortcuts pass their GPU tests and have run in game, the four together for several
sessions. v0.2.0's 1.3.1 changes ran for 40 minutes at the same frame rate as v0.1.0
(32.4 fps median on an RTX 4070 at 1080p, DLSS Ultra Quality, ray tracing on) with no
errors and no leaf glitches.
