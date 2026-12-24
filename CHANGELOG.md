# Changelog

## 0.5.0 - A new LarpRTX

**LarpRTX 0.5.0 is a new foundation, not just the next version.** LarpRTX is now built on the code base of a popular discontinued project, with LarpRTX's own work carried over on top of it. It replaces the LarpCity base that every earlier LarpRTX release used.

**Every earlier release (0.1.0 to 0.4.2) is now a legacy version.** Legacy releases get no further updates or fixes. They keep working as they are, and their update check announces 0.5.0 with a link to this page but does not install it.

**Install 0.5.0 fresh.** It cannot update a 0.4.x folder in place. Use `LarpRTX-Setup.exe`, or extract `larp-rtx-win64.zip` into a new, empty folder, then import your saves in the launcher under **Saves**. Keep your 0.4.x folder until you are happy with 0.5.0. The first start builds a new shader cache, so it takes longer than usual. See "Moving from a legacy release" in the README.

⚠️ AMD Radeon support is experimental (RDNA 2 or newer). Even high-end GPUs may crash, show missing textures or fail to start. Start with FSR and frame generation off.

### What is new compared with legacy LarpRTX

These come with the new base:

- **A real launcher** (`larp-rtx-launcher.exe`) in place of the legacy launch script and `options.ini`: game, save, settings and cache folders; console quality profiles and quality presets with undo; display, HDR and frame rate settings; key bindings; mod management with mod profiles; save import, backup and restore; a PC setup check; crash diagnostics with a prefilled issue report; and 14 languages besides English.
- **Runtimes installed for you.** The launcher downloads the Direct3D 12 Agility SDK and the DLSS, FidelityFX, XeSS, Streamline and SDL3 files your GPU and settings need, checks them against pinned hashes, and repairs files that fail the check.
- **Updates and rollback in the launcher.** **Settings → Launcher → Version** checks this repository's GitHub releases, installs a newer one after checking it against `SHA256SUMS.txt`, and can go back to an earlier release from 0.5.0 on.
- **A setup program**, `LarpRTX-Setup.exe`: a per-user install into `%LOCALAPPDATA%\LarpRTX` with Start Menu and Desktop shortcuts and an uninstaller. No administrator rights needed.
- **In-game settings on F10** (graphics, display, controls, key bindings, DualSense, controller and advanced), with an info panel that says when each change takes effect, and a **performance overlay on F9**.
- **Upscaling and reconstruction:** DLSS (including Ray Reconstruction), FSR and XeSS.
- **Frame generation is present** in this base (DLSS, FSR and XeSS frame generation). Legacy LarpRTX removed it. It stays in 0.5.0 as the base has it.
- **Controllers:** DualSense haptics, triggers, light bar and touchpad, PlayStation button prompts, and SDL input for controllers that do not respond.
- **Ultrawide and any resolution** with a scaled HUD, **smooth frame pacing**, a **rain fix**, and a remembered game display and window.
- **Experimental AMD Radeon (RDNA 2+) and Linux** (Wine or Proton) support.
- **A benchmark page** that runs [VIrage](https://github.com/VIrage-bench/VIrage) and keeps a report of each run.

### Brought over from LarpRTX

- **First-person view through the game's own prompt.** The game's first/third-person prompt (Y or Triangle on the perspective screen) now switches the view, using the game's own view modes and distance presets, without an extra blink. This replaces the base's older forced first-person mode, and the frame warp still follows the view.
- **LarpRTX itself:** the name throughout the launcher, the in-game menu, the overlay and the logs; `larp-rtx.exe` and `larp-rtx-launcher.exe`; the RT logo; and the default **LarpRTX** colour scheme, now graphite black and NVIDIA green (#76b900) in the launcher, the window frame and the overlay.
- **Updates and reports from this repository.** Update checks, downloads and issue reports go to [github.com/cixxwastaken/larp-rtx](https://github.com/cixxwastaken/larp-rtx). Downloads are accepted only from GitHub's release asset hosts, and only for the exact release file asked for.
- **The LarpRTX community** on [Fluxer](https://fluxer.gg/pyn9buDF), linked from the launcher's side rail.
- **VIrage support:** the benchmark page uses VIrage's official v0.7.3 package from GitHub, checked against its SHA-256, with the `virage-reference`, `atlantic` and `atlantic-day-night` tracks.
- **Old core paths carried forward:** a saved core path to `larp.exe` (LarpCity, legacy LarpRTX) or to the discontinued project's core moves to the `larp-rtx.exe` that ships with the launcher.

The new base already has its own version of much of legacy LarpRTX's work, so these needed no port: the exact float shortcuts, batched detiling of streamed mips, submit ahead, deferred command lists, fast-trace ray-tracing structures and send-as-prepared, fat LTO release builds, helper lanes in wave operations, `clzero` loops on Intel, no EcoQoS background throttling, VIrage run setup, and the DLSS reactive mask.

### Not in 0.5.0 yet

These legacy LarpRTX changes are not in the new base yet. They are planned for later releases, one at a time, each checked in game against 0.5.0:

- fewer shader sync points on NVIDIA (upstream #772, legacy `LARP_W32_BARRIER_OPT`);
- ray-tracing structures kept until their rebuild has run;
- loose memory windows kept clear of GPU-owned buffers (upstream #392) and refused before they are made (#6706);
- streaming waits woken when a copy is given up (#6855);
- the one-`WaveMatch` ray binning replacement, direct dispatches split in every dimension, present waits instead of forcing, and the smaller diagnostic switches.

### Behaviour that differs from legacy LarpRTX

0.5.0 keeps the new base's defaults for now:

- frame generation is available (see above);
- translated shader loops stop at 2^20 iterations in release builds (legacy 0.3.3 and later had no limit);
- the faster, inexact float mode is on by default on NVIDIA (legacy LarpRTX used only exact shortcuts);
- the base's logging defaults apply (legacy release builds wrote no log unless asked).

## Legacy releases

These releases were built on LarpCity and are no longer updated. Their downloads and notes stay on the [releases page](https://github.com/cixxwastaken/larp-rtx/releases).

- **0.4.2** - VIrage runs, Windows Defender exclusion.
- **0.4.1** - Shader heap fix.
- **0.4.0** - Updates itself.
- **0.3.3** - No shader loop limit.
- **0.3.2** - Fewer shortcuts.
- **0.3.1** - Visual stability hotfix.
- **0.3.0**, **0.2.1**, **0.2.0**, **0.1.0** - First LarpRTX releases.
