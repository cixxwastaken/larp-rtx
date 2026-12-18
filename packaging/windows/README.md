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
- `BUILD.txt`, `README.txt` and `INSTALL-UPDATE.txt`: say which build this is.
- No frame generation (from 0.2.1): the FULL package leaves out
  `bin\dlss\nvngx_dlssg.dll` (DLSS frame generation) and
  `bin\fsr\amd_fidelityfx_framegeneration_dx12.dll` (FSR frame generation).
  LarpRTX never loads either. An UPDATE extracted over an older install leaves
  them in place, unused; deleting them is safe.
