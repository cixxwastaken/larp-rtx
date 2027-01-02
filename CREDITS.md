# Credits

LarpRTX exists because many people published their work under open licenses. This file names them: the projects LarpRTX is built on, the people whose code, ideas or findings are in it, and the software it uses.

LarpRTX is licensed under **GPL-3.0-or-later** ([LICENSE](LICENSE)). Work from the GPL projects below is used under that license. The license texts of all other included software are in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

Something missing or wrong? Open an issue and it will be corrected.

- [Where LarpRTX comes from](#where-larprtx-comes-from)
- [Changes made since 0.5.0](#changes-made-since-050)
- [Projects](#projects)
- [People](#people)
- [Linux](#linux)
- [Included software](#included-software)
- [Downloaded on request](#downloaded-on-request)

## Where LarpRTX comes from

- **VIctory**, by Marvisak and contributors, is the original project LarpRTX descends from. [VIctory](https://github.com/Marvisak/VIctory).
- **[larpcity/larp](https://github.com/larpcity/larp)** (LarpCity) and its contributors (GPL-3.0-or-later) were the base of LarpRTX up to 0.4.2. Dozens of their CPU, GPU, ray tracing, shader and correctness improvements are in the current version too, including `#183`, `#709`, `#835`, `#930`, `#1017`, `#1092`, `#1127`, `#1140`, `#1150`, `#1260`, `#1279`, `#1380`, `#1400`, `#1403`, `#1418`, `#1432`, `#1436`, `#1437`, `#1444`, `#1447`, `#1459`, `#1465`, `#1477`, `#1525`, `#1526`, `#1549`, `#1558`, `#1585`, `#1640`, `#1672`, `#1679`, `#1684`, `#1700`, `#1712`, `#1713`, `#1716`, `#1717`, `#1719`, `#1735`, `#1755`, `#1769`, `#1774`, `#1818`, `#1820`, `#1837`, `#1855`, `#1860`, `#1864`, `#1874`, `#1965`, `#2458`, `#2767`, `#2811`, `#2998`, `#3096`, `#3121`, `#3145`, `#3157`, `#3179`, `#3251`, `#3392`, `#3531`, `#3715`, `#3765`, `#3794`, `#3987`, `#4059`, `#4913`, `#5225`, `#5400`, `#5409`, `#5459`, `#5646`, `#5693`, `#5698`, `#5706`, `#6131`, `#6204`, `#6291`, `#6330`, `#6509`, `#6596`, `#6659`, `#6758` and `#6767`.
- **VODKA**, by **[skuza](https://github.com/skuza-oss)** (skuzadev) and contributors (GPL-3.0-or-later), is the base of LarpRTX 0.5.0 and later, which is built on the source of VODKA 0.9.2. It has since been discontinued, and its repository, `github.com/skuza-oss/vodka`, is no longer available. skuza led it and wrote most of it. These people wrote code in it, as its history records them: 1tsethan, 60un, Adam, all3n1k, Altroo, andrewpozdnakov7-jpg, BeBanana1, Black_reaper, Blaue Gurke, BoogieWoogie23, Byte Wizard, CAT, Cergo666, CHampppppppp, Christopher Sundeby, Cuk-o, Dal Cerro Enzo, David Ilie Alexandru, dim-ghub, dsh38, Eclipse team, Evgenii Fedoriachenko, fantastic-candy, Finesse9x, Gabriel Girouard, Habib, hajrs, harkis123, hodenbaer, HombaGay420, hombx, jermsjerms, Joldibaev, Jonas G. Morsch, Jospeh, justlacia, Kal0s-design, kstaff123, KurepaBoss, LarpedChimera, liandraraiane, lixonik, lunaeme, manfred, Mathis Hoarau, Mattouriste, Max Cleiton, mito551, Neutralepflaume, notgoodatstocks, Novus, nvdw1, openmubr, pitxyqq, QuantumOracle, R0hl1k, rinsrevenge, ripsnortntear, rodrigoyeahgfx, rodziggy, SACHIN YADAV, sanleesam, Selene0623, SixEyedVixen, slashkeyvalue, smasimar, somacoder, Sting Zhang, tckqt, tomk134, Troy, troyhayes, v8816, VGLALALA, xicvz and ابن بطّوطة.
- **larp (CNF build)** and its contributors provided VODKA's own source base. Upstream author [roystonfernz21](https://github.com/roystonfernz21).

In the lists below, a plain number such as `#1201` is a pull request or issue of VODKA ("the base project" below) or of LarpCity.

## Changes made since 0.5.0

Work by other developers that LarpRTX brought in after changing base, by the name on each commit:

- **Ibn_razzi**: 85 CPU and memory savings in drawing, queues, mips, heaps, shadows and streaming, and frame pacing after load spikes.
- **ابن بطّوطة** and **Ibn-batutta**: mip, staging, heap, pager, shadow and ray tracing memory fixes, pipelines published before they are saved, DirectStorage scheduling, DLSS frame generation paused while minimized.
- **ClemEsBot1**: video memory on 12 GB and nearly full cards, first binds of pipelines, warm starts kept across updates, AMD memory holding.
- **Sanjxz**: freed memory held until recorded lists have run, ray tracing batch splits, raw reflection frames, hit record views, title guards.
- **grosterr**: buffer view and promoted view fixes, DirectStorage readers on busy CPUs.
- **lixonik**: buffer view refresh after a cut, descriptor and ray tracing scratch savings, the single-plane Frame Warp guard.
- **ERROR890**: submission lock order, frame generation resets on camera cuts. Both by way of **Mothercore** (GPL-3.0-or-later).
- **recompdev**: hair tables and raw reflection fixes, from Tequila.
- **Sinkleberg**: lifetime of recordings that hold freed memory.
- **hombx**: title-screen lookup guard, large DirectStorage records.
- **rodziggy**: refused threads, tasks of closing queues.
- **samblian**: raw reflections at native 4K, viewport particle dispatch.
- **xicvz**: DLSS frame generation order with async compute.
- **corych**: read-back holds. **Habib**: unused frame generation inputs. **vanya890**: read-back unmapping. **FIocker**: very bright raw reflections, from larp-more-better PR 554 by **Bionov**.
- **gamingwithhomie**, **mihalij** and **vanya890** wrote the LarpCity `#835` memory fix; **ka1qux** found its cause.
- **Stygia** (reqlay) and **ExzoTikStyle** wrote the first-person view (LarpCity `#2767`).
- **opj161** developed the choice of which threads translate command lists while frame generation runs.
- **Shorty** developed the longer Reflex wait after a pause the frame cap ends.

## Projects

- **Bedrock**, by sanzaru-js (GPL-3.0-or-later), provided the ray tracing order, late and refused structure handling, pipeline waits and present order.
- **[recompdev/tequila](https://github.com/recompdev/tequila)** (GPL-3.0) provided descriptor stages, two-phase retirement, heap packing, scheduling and hitch counters, raw reflection fixes, graphics presets and more.
- **[larp-more-better](https://github.com/larp-more-better/larp-more-better)** (GPL-3.0-or-later): **EmanuelErnesto** provided single-pass mip-0 detiling and direct plain-file DirectStorage reads (PR #219). Also from it: small-buffer packing, streaming category floors, graphics presets, resource cleanup, frame timing, descriptor waits, output rate handling and the raw reflection path for Ray Reconstruction.
- **Beer by Foxhound** (`readmet3xt-lab/Beer-by-Foxhound`, GPL-3.0-or-later) provided the raw reflections behind that path, Ultra GI ranges, and fixes in translation, video memory, indirect draws, input and launcher settings.
- **[larpalpatin/LarpCeption](https://github.com/larpalpatin/LarpCeption)** v2 (**REA**'s `super4-gpu-only`, `35bfab6`, GPL-3.0-or-later) originated dynamic LPT scheduling with ready-phase hoisting, the lighting splits and the phase 11 scene/water/SSR split. It came by way of **[cuddlyblanket/larp-frontier](https://git.gtahub.st/cuddlyblanket/larp-frontier)** and larp-more-better. See [Frontier's credits](https://git.gtahub.st/cuddlyblanket/larp-frontier/src/commit/2d1a38811dfb9806b04db75a51a4eaf5ba389fcc/CREDITS.md).
- **[ka1qux/Clancy](https://github.com/ka1qux/clancy-larp)** (GPL-3.0) provided the translation manifest framework, per-profile output digests, script frame layout, heap feeding and page overlap checks. **LinkoArts** contributed the entity search recovery used by the script guard, and **Jardiim** the shared shadow hits.
- **Whiskey**, by **[@frizzynero](https://github.com/nerofrizzy)** (GitHub nerofrizzy, GPL-3.0), provided the shader cache write fallback, opt-in sun-shadow tile packing, paired shadows, barrier joining, staging and descriptor cleanup, and shader optimizer passes.
- **[Darner](https://git.gtahub.st/TrustNo1/Darner)**, by TrustNo1 (also tyr0nsur, paales and trustno1-coder) and contributors, provided mouse and keyboard bindings, 1:1 mouse look, map and menu hooks, button prompts, HDR output, crash handling, frame pool guards and the post-processing strips (`depth_of_field`, `vignette`, `aim_vignette`, `dark_edges`), originally by way of **[VIda](https://github.com/Zelbrad/VIda)** and **ZiZc3**'s VI-Patch. Darner also provided the benchmark baseline.
- **[joshdude/PengVIn](https://git.gtahub.st/joshdude/PengVIn)** (GPL-3.0-or-later) provided the basis for Linux PCIe and Resizable BAR diagnostics, log search that ignores ANSI escape sequences, the sharded texture layout cache and the button prompts, with vector drawings by **xafters** and the side-button design by **Lucas_M54**. It also diagnosed camera cuts.
- **[MrEikka/jaxe](https://git.gtahub.st/MrEikka/jaxe)** (GPL-3.0) provided the XeSS frame generation source, cube range checks via **ByBogdy**, and half-float rounding and tests, ported by **notgoodatstocks** (`#4879`).
- **Community Enhanced larp** (`gamingwithhomie/larp`) and its contributors provided correctness, stability, performance and screen-effect work: save recovery, indirect-record validation, BC7 dictionary decoding, GPU buffer sync and readback, the `Wait32BitValueX` mask, the Chapter 1 hang fix, upload deduplication, video memory, ray tracing and query optimizations, and the screen-effect wiring of PR #591.
- **[OceanDrive](https://oceanport.site/SpaYco/OceanDrive)**, by SpaYco and contributors (GPL-3.0), provided async depth-tested geometry, depth-only, shadow and quad-mask pipeline compilation, slow pipeline diagnostics, the Series S native TAAU fallback, barrier merging and automatic NVIDIA shader-heap profile setup.
- **GIMZZY** (`GimzzyLarpSrcV3.0.0`, GPL-3.0-or-later) provided the audio crackling fixes, memory leak and settle-hitch cures (`drivercache`, `sweepfree`, `cardwait`), GPU overlap and ray tracing improvements (`sendprep`, `placeline`, `LARP_RT_FAST_TRACE`) and the shader passes `meshexact`, `interphigh` and `f16native`.
- **VGLALALA**'s Radeon fork and **iceboerg00/larp-amd** (GPL-3.0-or-later) provided most of the Radeon support, with work by **lemonteaau**, **TibixDev**, **LeagueRaINi**, **ddxsuperman**, **lucasreis1** and **silverspell03**. VGLALALA also identified the five pixel shaders of the optional discard workaround.
- **fablinoo/kelvaroq** (GPL-3.0-or-later, Copyright (C) 2026 the Kelvaroq contributors) provided the wide lighting tile data, ported by **challi1337** (`#3916`).
- **DropItLikeItsHot** (DILIH, `RicerBoy/DropItLikeItsHot`, GPL-3.0-or-later) provided `LARP_FILLED_LEVELS` (`#764`) and the culling wait behind `LARP_CULL_FIRST`.
- **MiniXS** (`Androtim/MiniXS`, GPL-3.0-or-later) and **Boxon** (`CaullenOmdahl/Boxon`, GPL-3.0-or-later) provided descriptor remake fixes (`#469`, `#471`), address-striped write watching with 4 KiB dirty tracking, hybrid frame waits and the dynamic worker boost (`#482`).
- **[Chris346logo/dualsense-ps5-parity](https://github.com/Chris346logo/dualsense-ps5-parity)** 1.3 (GPL-3.0-or-later) provided the DualSense haptics, controller speaker, engine haptics, rumble and trigger work. **twinsticks** integrated and extended it: Bluetooth haptics, touchpad, light bar, button remapping, prompts that follow the device in use and the low-memory reservation.
- **VIscosity** (`FrancescoGelosoEterea/VIscosity`, GPL-3.0), with code by **marquezinii**, provided DualSense report parsing.
- **lobomfz** (VIctory-xmem, `#273` and `#466`) documented the light bar's effect target and the haptics mix group. **[vingt-2/dualsense-companion](https://github.com/vingt-2/dualsense-companion)** (MIT), **[egormanga/SAxense](https://github.com/egormanga/SAxense)** and **Nielk1**'s TriggerEffectGenerator informed the Bluetooth audio and trigger formats.
- **Mouse and keyboard controls** were adapted from `CNF-Mouse-Keyboard`, `Night6767/NativeKeyboardandMouse`, Darner and LarpCity.
- **tomk134**'s Frame Warp work (GPL-3.0-or-later) provided the warp field, stick velocity predictor, mouse smoothing, timing normalization and enabled-mode defaults. **[chasmlol/reflex2-framewarp-reshade](https://github.com/chasmlol/reflex2-framewarp-reshade)** (MIT) provided the axis calibrator and trust gate.
- **[VI-Ultrawide](https://github.com/outcome/VI-Ultrawide)** 0.1.9, by outcome (MIT, Copyright (c) 2026 PicaroDL), provides ultrawide and any-resolution support with a scaled HUD.
- **[sov87/larp-weather-fix](https://github.com/sov87/larp-weather-fix)** (GPL-3.0) provided the weather fix. The rain fix is by **Enlil**, rebased by **kGierek** (`#2326`), from **[KetcappDev/Larp-Universal-Rain-Fix](https://github.com/KetcappDev/Larp-Universal-Rain-Fix)** (MIT).
- **Hustler**, by CoinTosser and contributors (GPL-3.0-or-later), provided blend handling for dual-source outputs, via Darner.
- **ReVIctory** provided the design of the thin command lists.
- **XCL**, by ivall and contributors, served as a reference for title behavior. The resulting fixes were written in VIctory's code.
- **DriveLab** (MIT) found the letterbox instruction.
- **openNR**, by clshortfuse, is the neural rendering build that the direct path supports.
- **[tstack](https://github.com/t3dotgg/tstack)**, by Theo Browne (MIT), is the source of ten of the repository's agent workflows.

## People

**Graphics, shaders and ray tracing**

- **mythical** wrote the screen-space reflection ray pre-pass and idle LDS read rules in LarpCity `#4059`. They came via Frontier and **SousaTrashBin**/larp, which also found a skipped ray tracing dispatch.
- **megafist-dragon** contributed local shadow rules via Tequila. [Frontier credits affluentlizard](https://git.gtahub.st/cuddlyblanket/larp-frontier/commit/d46b4937e5addbca2390cfe41917d8e7376a2a9c) for its related plain-visibility shadow atlas fix. The filter normalization is from **Zedjones**.
- **iws322112** wrote the facial animation shader (LarpCity `#183`), via lucasreis1. **m0rsec** contributed to its Radeon version (`#1192`).
- **geektechniquestudios** developed the fog tile bounds fix (LarpCity `#2998`), ported by **rinsrevenge**, who also worked on the indirect work limit (`#904`) and shutdown (`#385`).
- **oVolkra** corrected the layout of 3D texture mip levels across depth blocks, and the menu's wait for neutral input (`#1118`).
- **hodenbaer** contributed pipeline, heap, water reflection, structured control flow and shader translation work (`#1201`, `#1430`, `#1489`, `#1498`, `#1505`, `#1521`, `#1541`, `#1580`, `#2451`, `#4029`).
- **ZerefDragnee1l** (`#1558`, `#3765`, `#3987`), **ExzoTikStyle** (`#6291`, `#6758`), **Arkenoz** (`#1008`, `#1088`, `#1141`), **PoolBoyVI** (`#1285`), **MarkPorohnja** (`#902`), **KleynArt** (`#585`, `#601`), **conewaffler** (`#6596`), **soothad** via **Neutralepflaume** (`#3586`), **rison1337** (`#1566`), **nuntax** (`#142`), **lanjak** (`#5459`), **Bruno** and **aqu1nex** (`#533`, with **freyandere**, `#5090`) contributed shader rules, translation and tests.
- **Nerr**/larp-nerr provided the full-resolution water resolve.
- **gamingwithhomie** wrote the hit record ends (LarpCity `#1150`) on an idea by **ZakME** (clubsandwich).
- **TokyoMkt** (`#1043`, via CGBJ), **HailLucifer666** (`#1090`, `#1678`), **Nik1313132** (`#4678`), **BUZZARDGTA** and **Obuk0** (`#3340`, `#4360`), **mynzjerko**, **Mae McConigly** and **vanya890** (`#1260`), **lysergia25** (`#6204`), **dekrom** (`#4021`) and **CUWF** (`#1048`) contributed pipeline, culling, barrier, view and vendor fixes.
- **wish131400** and **SergeAx** (Sergey Aksenov, `#470`) provided the BCPack decoder and its test vectors.
- **CreativeNa** reported a compiler compatibility problem in two replacement shaders.

**Upscaling, frame generation and frame pacing**

- **bangforyourbuck-sudo** (`#479`), **somacoder** (`#272`), **Git-Uzair**, **morphberry** (`#3157`), **Giuseppe Barchetta**, **Jx275**, **amazedturnip** (`#2531`, `#3633`) and **0xNic11** (`#3123`) built the neural rendering support.
- **fantastic-candy** (`#2826`, `#2918`, `#3028`), **vaststudios** (`#669`, `#672`), **timorjay** (`#979`), **NebulaeTUT** (`#3741`), **MiB119** (`#2566`), **Anon0ne** (`#1073`, `#3164`), **fromthemoonx** (`#4984`) and **HombaGay420** (`#2835`, `#3806`, `#3816`) contributed upscaler, frame generation, pacing and driver cache work.

**Memory, streaming and scheduling**

- **wh0am-i** contributed the design for retaining warm pipeline lists across configurations.
- **borxR** contributed save read size checks (`#1324`) and counter guards (`#1689`).
- **MrHumanRebel** (`#947`), **Ki4o112** (`#1174`, `#1199`), **Testgithub-cpu** (`#1377`), **JamesCicada** (`#1675`), **likecrank-dotcom** (`#2008`), **dazacode** (`#919`), **otormund** (`#677`), **iPixzl** (`#3186`), **SnakeD** (`#5409`), **Xyzstk** (`#3392`), **RussianSanta12** (`#6659`), **Bud-Open** (`#1279`), **marquezinii** (`#1276`, `#1296`), **Elijah-J** (`#2619`), **uttogg** (`#3051`), **eyyun**, **jfm1894** (`#3863`, `#6330`), **Jarvis-69** and the **bogdy** fork contributed memory, streaming, upload and scheduling work.

**Title fixes, input, saves and launcher**

- **deebsy**, **vMohammad24** and **Kal0s-design** (LarpCity `#709`), **0-afk620** (`#2700`), **sanleesam** (`#3217`), **notgoodatstocks** (`#4882`), **switchboy** (`#1428`), **BigBungus1234** (`#3402`), **Strykus** (`#1084`), **Selene0623** (`#4044`), **s3lverd** (`#4913`) and **pLexiiCoGrapher** (`#1391`, `#1393`, `#1394`) contributed title hooks, recovery, controls and task handling.
- **YCX81** contributed launcher diagnostics for fatal missing imports. **kenmadev** (`#521`), **Skila** and **mkipp77-labs** contributed settings profiles, mod profiles and mod updates.

## Linux

Thanks to **HadesX23** for the GE-Proton selection improvements, **XiRIseven** for the Proton launch flow, compiler source, Opus cross-build fixes and NVIDIA testing, LarpCity for the original Linux scripts, **portastorta** for independent build testing and **theolindqvistcode** for the Wine GPU and shader investigations.

## Included software

- **Opus**, by Xiph.Org and contributors, decodes speech and music.
- **libdeflate**, by Eric Biggers, decompresses game data.
- **D3D12 Memory Allocator**, by AMD.
- **NVIDIA Image Scaling**, by NVIDIA.
- **FFmpeg**'s WMA Pro decoder is the model for the XMA decoder, which uses its tables.
- **Mesa**: texture layouts follow AMD's address library, and the instruction tables come from Valve's ACO compiler.
- **Archivo**, by the Archivo Project Authors (Omnibus-Type), is the font of the overlay and launcher.
- **Tauri**, **Vite**, **TypeScript** and the Rust libraries listed in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

## Downloaded on request

These are not part of LarpRTX. The launcher and `scripts/get-runtimes.ps1` download them from their publishers, check them, and save any license terms the publisher supplies beside them: Microsoft Direct3D 12 Agility SDK, NVIDIA DLSS, Streamline and Reflex, AMD FidelityFX SDK, Intel XeSS SDK, SDL3, **[Universal MFG-Unlocker](https://github.com/dashdogy/MFG-Unlocker)** by dashdogy (DLSS Frame Generation on RTX 20, 30 and 40), and the DLSS INT8 Accelerator by sdli1995.

NVIDIA, GeForce RTX, DLSS, AMD, Radeon, Intel, XeSS, PlayStation and DualSense are trademarks of their owners, who do not endorse LarpRTX.
