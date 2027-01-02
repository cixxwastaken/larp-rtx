# Changelog

## 0.6.1 - Full credits

**Updating from 0.6.0:** use **Settings → Launcher → Version** in the launcher, or install `LarpRTX-Setup.exe` over your current install. Saves, settings and the shader cache are kept.

The game runs exactly as in 0.6.0. This update is about giving credit properly.

- **The README names the project LarpRTX is built on, and its author,** with a link.
- **CREDITS.md** is new. It lists the projects LarpRTX is built on and everyone whose work is in it.
- **THIRD-PARTY-LICENSES.md** is new. It holds the licenses of all included libraries, source and fonts.
- From now on a release can't be built unless these files are complete and up to date.

If you update from inside the 0.6.0 launcher, the two new files arrive with the update after this one. The ZIP and the installer have them now.

## 0.6.0 - Truer to the console

**Updating from 0.5.3:** use **Settings → Launcher → Version** in the launcher, or install `LarpRTX-Setup.exe` over your current install. Saves, settings and the shader cache are kept.

This update is about showing what the game actually asked for: no skipped objects, no rays into an empty world, no frames shown out of turn. It is not a speed update.

### Picture

- **Ray tracing sees the whole scene.** The game often sends rays before the scene they need has been built. Those rays used to find nothing. On NVIDIA cards they now find whatever the graphics card has built by the time they run, so reflections and lighting no longer miss objects for that reason.
- **Objects no longer drop out of ray tracing for seconds at a time.** When the game moved an object's ray tracing data and the move failed, the object could be missing from reflections and lighting for up to 40 seconds. It is now rebuilt the next time the game updates it.
- **Objects are no longer left out while their shader is being prepared.** The game now waits for the shader instead. The first visit to a new place can pause a little longer; after that it is saved.
- **Frames wait their turn.** A frame is shown only once the work it depends on is done.
- **Sharpening is off by default,** as on the console. If you set a strength yourself, it is kept.
- **Bright reflections** in glass and water no longer show black spots.
- **Reflections at native 4K:** a fix for ghosting.
- **Lights in distant windows** no longer use out-of-date results.
- **Hair** reads the right strand width.

### Frame generation

- **Quality presets no longer turn frame generation on.** It is off unless you turn it on, and presets leave your choice alone.
- It pauses while the game is minimized and comes back reliably afterwards.
- It resets only when the camera really cuts, and it waits for the picture to be finished before using it.
- It gives back video memory it no longer uses.

### Memory and stability

- **PCs short on memory:** when less than 6 GB is free, blocks of game memory that hold nothing are moved out of RAM.
- **Cards with less than 12 GB available to the game** use smaller memory pools, to lower video memory use.
- **AMD:** freed memory is no longer held back by default. It could fill 20 GB of video memory within a minute on some cards.
- **NVIDIA:** a guard against a driver crash seen on RTX 5060 and 5060 Ti cards.
- A crash at startup and two more in the game's own code are guarded against.
- Ray tracing structures that didn't fit in memory are tried again later, so an object is no longer missing from reflections for as long as it is loaded.

### Loading

- **Prepare Shaders** finds the game's shaders in seconds instead of reading through 44 GB of files. This helps most on slow drives.
- From this version on, an update no longer makes the next start describe every shader again. The first start of 0.6.0 still does it once.

### Launcher

- The **News** tab has a new layout, with the latest post in full and older ones below it.
- The Fluxer links use the new permanent invite.
- **Hub:** name changes show on the leaderboards at once, and developers can have a **Dev** tag next to their name.

### Under the hood

- About 90 small changes cut repeated work when preparing frames, streaming textures and managing memory.

### Known issues

- **AMD:** the first ray tracing fix above is off by default, because nobody has tested it on an AMD card yet and an earlier version of those passes hung one. To try it, start the game with `LARP_DROP_UNBUILT_RT=0` and tell us your card and how it went.
- **Ray tracing:** an object can still be missing from reflections for a while if part of it hasn't finished loading. We have also seen small props vanish from a reflection when the camera turns, and are looking into it.
- **To compare with the old behavior:** `LARP_RT_ORDER=0` for ray tracing, `LARP_WAIT_PIPELINES=0` for shader waits and `LARP_PRESENT_FORCE=1` for frame order.

### Thanks

The ray tracing, shader wait and frame order fixes are adapted from **Bedrock** by sanzaru-js (GPL-3.0-or-later). Many of the other fixes come from **Tequila**, **larp-more-better** and other GPL-licensed projects; each commit names its author.

## 0.5.3 - The Hub

**Updating from 0.5.2:** use **Settings → Launcher → Version** in the launcher, or install `LarpRTX-Setup.exe` over your current install. Saves, settings and the shader cache are kept.

### The Hub

A new **Hub** tab for LarpRTX players: post benchmark results, compare them, and chat.

- **Joining takes one click.** There is no email or password: you get a random name like `QuietFalcon-417`, and your account is a key kept on this PC. Back it up under **Settings → Hub account** to use the same account on another PC. Nothing is sent until you press Join.
- **Results:** post a finished benchmark run with **Post to hub** on its page, then browse everyone's runs by track, VIrage version, graphics card, launcher version and resolution, fastest or newest first. Your name is always shown on the runs you post, and you can delete your own.
- **Leaderboards:** the fastest runs for each group of comparable runs, plus most runs posted and, just for fun, total playtime.
- **Profiles:** your hardware, your playtime and your list of runs are only shown on your profile if you turn them on in the **Me** tab. They are all off to start with.
- **Chat:** one live room for everyone, with a 300-character limit. New accounts can chat 10 minutes after joining. You can report a message for a moderator to look at.
- **Custom names:** after 25 hours of playtime shared on your profile, you can ask for a name of your own in the **Me** tab. A moderator checks it before it's applied.
- **Re-rolling your name:** the first one is free, then once every 30 days. Delete your account at any time under **Settings → Hub account**; your runs go with it.
- **Network use:** the launcher only talks to the hub while you have joined and the Hub tab is open, and chat only stays connected on the Chat sub-tab.

### Other changes

- Launcher messages can now name their own close button, for example "Maybe later".

## 0.5.2 - News tab and live notices

**Updating from 0.5.1:** use **Settings → Launcher → Version** in the launcher, or install `LarpRTX-Setup.exe` over your current install. Saves, settings and the shader cache are kept.

### News and notices in the launcher

- **A News tab** at the end of the tab row shows news, tips and known issues from the LarpRTX team, newest first. A dot on the tab means there is something you haven't read.
- **Notices without an update:** the team can now post a short banner, a note in the corner or a one-time message to the launcher, for example about a known issue, without shipping a new version. Banners close with ✕, and a message's button can take you straight to the page or setting it is about.
- Messages can be aimed at the PCs they matter for, such as a tip shown only on cards with enough video memory. That check happens on your PC; nothing about it is sent.
- **What it sends:** the launcher reads one file from GitHub when it starts and every few minutes. The request carries no cookies, no launcher version and nothing about you or your PC.
- Links in messages open only on the LarpRTX GitHub, Fluxer, Discord and NVIDIA sites.
- Popups wait until the game, an install or an update has finished, and notes in the corner wait until the launcher is on screen. Animations follow your system's reduce-motion setting.
- **Turn it off** under **Settings → Launcher → News and messages**. Off means no checks and nothing shown.

### Performance reports

- If you share performance reports, they now also say **which frame generation actually ran** (off, DLSS, FSR or XeSS, and its multiplier), not only what the setting asked for.
- **Time spent in other windows is left out:** while the game is in the background (for example minimized, or with another window in front), its frame times no longer count, so menus and alt-tabbed time don't skew the figures. The report says how many minutes were left out.
- Nothing else about reports changes: they are still only sent if you said yes, and are private and never published.

## 0.5.1 - Performance reports and stability fixes

**Updating from 0.5.0:** use **Settings → Launcher → Version** in the launcher, or install `LarpRTX-Setup.exe` over your current install. Saves, settings and the shader cache are kept.

### Performance reports (you choose)

- **The launcher asks once** whether it may send a short performance report after each play session of 5 minutes or more. Nothing is collected or sent unless you say yes, and **No thanks** is the default. Closing the question counts as no.
- **What a report holds:** your graphics card, processor, memory and Windows version; the main graphics settings; how smoothly the game ran (average frame rate, 1% lows and frame times); the peak video memory used; and a random install number the launcher makes, so reports from one PC can be told apart. **Show an example report** in the question shows exactly what your PC would send.
- **What is never sent:** names, folder paths, saves or your list of mods. Your network address is never stored.
- **Turn it off any time** under **Settings → Launcher → Share performance reports**. Turning it off deletes the install number.
- The reports are only for finding problems on different hardware. They are private and never published.
- The launcher reads the game's own log for this, so the game runs exactly the same whether you say yes or no.

### Fixes

- **Cold starts:** a finished pipeline that a draw is waiting for is now handed over before it is saved to the cache, instead of waiting behind the cache writer for up to five seconds. This removes most dropped or missing draws while the shader cache is still being built.
- **Graphics cards that are nearly full** keep the game's main graphics heap in video memory, so Windows no longer moves it to system memory. `LARP_RESIDENCY_TITLE_HEAP=0` turns this off.
- **Explosions:** the sprite particle pass that ended two GPU crashes is now held to the card's limits.
- **Storage reads on 13 to 16 thread processors and hybrids with 4 to 7 E-cores** no longer stall behind busy cores, which caused freezes while driving. `LARP_DSTORAGE_ECORES=1` binds the readers to the E-cores again.
- **Memory is given back sooner:** idle upload space, command lists, texture streaming queues, read-back holds and storage scratch space are reclaimed once they are no longer used.
- **Stale data:** buffer views are refreshed after a copy is cut, padded views read from the right copy, and ray-tracing returns from before a pool drain are dropped.
- **Fewer hard stops:** the game keeps running when Windows refuses a new thread, a task queued while its port closes still runs, and the title-screen kind lookup answers instead of failing.
- **Draws get half of the command-list slots,** so a busy frame no longer runs out of them.
- **The update check** shows the latest release's details and links again when you are already up to date.
- **Benchmark kits** that ask for exact shader math or for draws to wait for their pipelines now get them.
- A ported fix for ray-hit lookups (`LARP_HIT_RECORD_ENDS`) is **off by default** until it is seen working on a GPU. `LARP_HIT_RECORD_ENDS=1` turns it on.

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
- **The LarpRTX community** on [Fluxer](https://fluxer.gg/at8ZSuGC), linked from the launcher's side rail.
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
