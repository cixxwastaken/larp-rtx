# Package files changed from LarpCity's

The release zips are LarpCity v1.3.0's Windows NVIDIA FULL and UPDATE packages with
LarpRTX's `bin\larp.exe` and `bin\shader-replace\`, and these changes:

- `launch.ps1` (`Larp\bin\launch.ps1`): an `options.ini` key `log` (`off` by default).
  Off, it sets no `LARP_LOG` and writes no `logs\play.log`; on, it writes `logs\play.log`.
  Its build line names this repository.
- `options.ini` (`Larp\options.ini`, FULL only): the `log` key, `off`; the `update_check` key, `ask`.
- `update.ps1` (`Larp\bin\update.ps1`) and `update.cmd` (`Larp\update.cmd`), both packages:
  at each start `launch.ps1` asks GitHub's API for this repository's newest release and
  compares its tag with the first line of `BUILD.txt`. `update_check` sets what follows:
  `ask` (default: asks whether to update before the game starts; `n` starts the installed
  version), `notify` (only says so), `auto` (updates without asking), `off` (no request at
  all). An update downloads the release's `*-windows-UPDATE.zip`, refuses it unless its
  SHA-256 matches the digest GitHub lists, copies every file it replaces to
  `update-backup\<old version>\`, extracts `Larp\` over the folder (never `data\`, `cache\`,
  `options.ini`, `controls.ini`, `user.env`, `user.ps1`, `game-dir.txt`, `mods\`, `logs\`), then
  starts the launcher again from the new files. No network or GitHub: one line, and the game
  starts as it is. `update.cmd` checks and installs on demand (`-Yes`, `-CheckOnly`,
  `-ZipPath <zip> [-Sha256 <hex>]`).
- `nvheap.ps1` (`Larp\bin\nvheap.ps1`), both packages, and an `options.ini` key `nv_heap`
  (`ask` by default, `off`): before the game starts, `launch.ps1` reads the NVIDIA shader heap
  that applies to `larp.exe` (`larp.exe nv-profile`, about 0.2 s; nothing on other cards or when
  it cannot be read). Still the driver's 512 MiB, it asks once whether to raise it to 2048 MiB
  (1024 MiB on cards under 8 GB, by `nvidia-smi`); yes opens one administrator (UAC) prompt that
  runs `larp.exe nv-profile --mb <size>`, no writes `nv-heap-declined.txt` beside `options.ini`
  and is not asked again. `larp.exe nv-profile --remove` undoes the profile.
- `defender.ps1` (`Larp\bin\defender.ps1`), both packages, and an `options.ini` key `defender`
  (`ask` by default, `off`): with Windows Defender's real-time protection on (`Get-MpComputerStatus`,
  no administrator needed), `launch.ps1` asks once whether to add a Defender **process exclusion** for
  `bin\larp.exe` (Defender skips the files larp.exe opens: shader cache, game files, a VIrage run's data
  folder; other programs' use of them is still scanned). Yes opens one administrator (UAC) prompt running
  `Add-MpPreference -ExclusionProcess <larp.exe>` and writes `defender-excluded.txt` beside `options.ini`
  (its first line is the path; a moved folder asks again); no writes `defender-declined.txt`. Undo in
  Windows Security > Exclusions, or the `Remove-MpPreference` line in `defender-excluded.txt`. Tested
  with fakes by `tools/launcher-tests/defender-prompt.ps1`.
- `BUILD.txt`, `README.txt` and `INSTALL-UPDATE.txt`: say which build this is.
- No frame generation (from 0.2.1): the FULL package leaves out
  `bin\dlss\nvngx_dlssg.dll` (DLSS frame generation) and
  `bin\fsr\amd_fidelityfx_framegeneration_dx12.dll` (FSR frame generation).
  LarpRTX never loads either. An UPDATE extracted over an older install leaves
  them in place, unused; deleting them is safe.
