# Package files changed from LarpCity's

The release zips are LarpCity v1.3.0's Windows NVIDIA FULL and UPDATE packages with
LarpRTX's `bin\larp.exe` and `bin\shader-replace\`, and these changes:

- `launch.ps1` (`Larp\bin\launch.ps1`): an `options.ini` key `log` (`off` by default).
  Off, it sets no `LARP_LOG` and writes no `logs\play.log`; on, it writes `logs\play.log`.
  Its build line names this repository.
- `options.ini` (`Larp\options.ini`, FULL only): the `log` key, `off`.
- `BUILD.txt`, `README.txt` and `INSTALL-UPDATE.txt`: say which build this is.
- No frame generation (from 0.2.1): the FULL package leaves out
  `bin\dlss\nvngx_dlssg.dll` (DLSS frame generation) and
  `bin\fsr\amd_fidelityfx_framegeneration_dx12.dll` (FSR frame generation).
  LarpRTX never loads either. An UPDATE extracted over an older install leaves
  them in place, unused; deleting them is safe.
