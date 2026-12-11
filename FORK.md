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

Changes 1 and 2 were upstream work when they were taken; credit for them belongs to
their authors.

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
float shortcuts pass their GPU tests and have run in game, the four together for a short
session so far.
