# Package files changed from LarpCity's

The release zips are LarpCity v1.3.0's Windows NVIDIA FULL and UPDATE packages with
larp-rtx's `bin\larp.exe` and `bin\shader-replace\`, and these files changed:

- `launch.ps1` (`Larp\bin\launch.ps1`): an `options.ini` key `log` (`off` by default).
  Off, it sets no `LARP_LOG` and writes no `logs\play.log`; on, it logs as LarpCity's does.
  Its build line names this repository.
- `options.ini` (`Larp\options.ini`, FULL only): the `log` key, `off`.
- `BUILD.txt`, `README.txt` and `INSTALL-UPDATE.txt`: say which build this is.
