# larp-rtx: how it differs from LarpCity

`larp-rtx` is a personal fork of [LarpCity](https://github.com/larpcity/larp), tuned for
NVIDIA RTX cards with ray tracing on. It is **LarpCity v1.3.0** plus the changes below,
and nothing else: every other file is upstream's. It contains no game files, code or
assets, and is GPL-3.0-or-later like upstream (see [LICENSE](LICENSE)).

Upstream's own README, build steps and documentation all apply unchanged.

## Changes on top of v1.3.0

| # | Change | Where it comes from | What it is for |
|---|---|---|---|
| 1 | **Mesh-shader stale user data fix** | Upstream PR [#2811](https://github.com/larpcity/larp/pull/2811) (by cafeoh), merged to upstream `main` after v1.3.0 was cut; cherry-picked | NVIDIA's driver could hand mesh-shader pixel programs stale constant data, which showed as black, flickering or missing textures (upstream issue #433). In our runs this fixed the texture loss. |
| 2 | **Loose memory windows kept clear of GPU-owned buffers** | Upstream PR [#392](https://github.com/larpcity/larp/pull/392) (by Lakanya), open upstream when taken; its three commits cherry-picked | The 4 MiB write-combined windows over title memory could overlap buffers the GPU owns, so the title read stale bytes there (`larp_gpu::regions` errors). Targets the title-code crash in upstream issue #2568. |
| 3 | **Review fixes for #2** | This fork | The taken-range lookups are skipped unless the owned table's fast snapshot says a GPU-owned buffer could be in range, so most windows and copies never read the map; the clamp walks down past pool ranges to the nearest GPU-owned one; the window is clamped with one map read. New unit test. |
| 4 | **`LARP_HOST_FLOAT` bit 0 made exact** | This fork | The opt-in native `FMax`/`FMin` shortcut dropped the console's `-0 < +0` ordering, so `max(-0, +0)` could give `-0`. It now uses the native instruction only where that can't change the result (a constant side), and the full form otherwise. A new GPU test checks it bit for bit against the full form on the hardware device and on WARP, signed zeros, subnormals and NaN included. |

Changes 1 and 2 were upstream work when they were taken; credit for them belongs to
their authors.

## What stays the same

- Default behaviour: `LARP_HOST_FLOAT` is still off unless you set it, and still
  NVIDIA-only.
- File names, folders, settings and every `LARP_*` variable are upstream's.
- No telemetry or debug switch was added; nothing here runs unless upstream's code
  already would.

## Using it

Build it exactly as upstream's README describes. To try the float shortcuts on an
NVIDIA card, set `LARP_HOST_FLOAT=1` (all three) before launching. The first start
after changing it re-translates the shaders.

## Status

This is a working copy for one person's testing, not a release. Over several hours of
play with fixes 1 and 2 the texture loss has not come back, and neither has the crash
so far. A rarer case of #2's errors still shows up now and then: a GPU-owned buffer
taken inside a window made earlier, which the clamp at window creation can't see. The
exact float shortcut has passed its tests and is in testing in game. There are no prebuilt binaries here; use upstream's releases if
you want a supported build.
