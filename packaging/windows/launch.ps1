# Starts the game with the program in this folder, in its window, and waits for it to end. Started by
# series-x.cmd (the game sees an Xbox Series X) and series-s.cmd (which passes -SeriesS); both hand on
# -Intro, which keeps the game's intro video.
#
# The game's folder is read from game-dir.txt (configure.cmd writes it), the frame-rate cap and the
# stream budget from options.ini, both in the package's folder, at each launch. The shader cache, the
# game's saves and settings, and the log stay there too: cache\, data\, logs\play.log (written anew at
# each launch).
#
# Before the game starts, it asks GitHub whether a newer LarpRTX is out (options.ini `update_check`;
# update.ps1 does the work) and, as set there, says so, asks whether to update, or updates. On an NVIDIA
# card whose shader heap is still the driver's 512 MiB, it asks once whether to raise it (options.ini
# `nv_heap`; nvheap.ps1 does the work). With Windows Defender on, it asks once whether to add a process
# exclusion for larp.exe (options.ini `defender`; defender.ps1 does the work).
param([switch]$Intro, [switch]$SeriesS, [switch]$NoUpdateCheck)
$ErrorActionPreference = 'Stop'
$bin = $PSScriptRoot
$here = Split-Path -Parent $bin

$gameFile = Join-Path $here 'game-dir.txt'
if (-not (Test-Path $gameFile)) { throw 'no game-dir.txt: run configure.cmd first' }
$gameDir = (Get-Content $gameFile -TotalCount 1).Trim()
$title = Join-Path $gameDir 'game_scarlett_master.exe'
if (-not (Test-Path $title)) { throw "no game at ${title}: run configure.cmd again" }

# options.ini: `key = value` lines, `;` starts a comment. A key left out keeps the value below.
$ini = Join-Path $here 'options.ini'
$opt = @{ frame_rate = '60'; stream_budget = 'default'; log = 'off'; update_check = 'ask'; nv_heap = 'ask'; defender = 'ask' }
if (Test-Path $ini) {
    foreach ($line in Get-Content $ini) {
        $t = ($line -replace '[;#].*$', '').Trim()
        if (-not $t) { continue }
        $k, $v = $t -split '=', 2 | ForEach-Object { $_.Trim().ToLowerInvariant() }
        # A key this version does not know (left from an older package, as wave_lanes) is skipped, not fatal.
        if ($null -eq $v -or -not $opt.ContainsKey($k)) { Write-Warning "${ini}: skipped, not an option of this version: $line"; continue }
        $opt[$k] = $v
    }
}
if ($opt['frame_rate'] -notin '30', '40', '60') {
    throw "${ini}: frame_rate is 30, 40 or 60, not $($opt['frame_rate'])"
}
if ($opt['stream_budget'] -notmatch '^(default|[1-9][0-9]{0,6})$') {
    throw "${ini}: stream_budget is default or a number of MB (as 2000), not $($opt['stream_budget'])"
}
if ($opt['log'] -notin 'off', 'on') {
    throw "${ini}: log is off or on, not $($opt['log'])"
}
if ($opt['update_check'] -notin 'off', 'notify', 'ask', 'auto') {
    throw "${ini}: update_check is off, notify, ask or auto, not $($opt['update_check'])"
}
if ($opt['nv_heap'] -notin 'ask', 'off') {
    throw "${ini}: nv_heap is ask or off, not $($opt['nv_heap'])"
}
if ($opt['defender'] -notin 'ask', 'off') {
    throw "${ini}: defender is ask or off, not $($opt['defender'])"
}

# larp-rtx: is a newer version out? After an update, this launcher starts again from the new files.
$updater = Join-Path $bin 'update.ps1'
if (-not $NoUpdateCheck -and (Test-Path -LiteralPath $updater)) {
    . $updater
    if (Invoke-LarpUpdateCheck $here $opt['update_check']) {
        $again = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $bin 'launch.ps1'), '-NoUpdateCheck')
        if ($Intro) { $again += '-Intro' }
        if ($SeriesS) { $again += '-SeriesS' }
        & powershell.exe @again
        exit $LASTEXITCODE
    }
}

# larp-rtx: NVIDIA's shader heap still at the driver's 512 MiB? Asks once whether to raise it (nvheap.ps1).
$nvHeap = Join-Path $bin 'nvheap.ps1'
if (Test-Path -LiteralPath $nvHeap) {
    . $nvHeap
    Invoke-LarpNvHeapCheck $bin $here $opt['nv_heap']
}

# larp-rtx: Windows Defender scanning the files larp.exe writes and reads? Asks once whether to add a
# process exclusion for larp.exe (defender.ps1).
$defender = Join-Path $bin 'defender.ps1'
if (Test-Path -LiteralPath $defender) {
    . $defender
    Invoke-LarpDefenderCheck $bin $here $opt['defender']
}

# Only these switches: none taken over from the shell this is started in.
Get-ChildItem env:LARP_* | ForEach-Object { Remove-Item "env:$($_.Name)" }
$env:LARP_CACHE_DIR = Join-Path $here 'cache'
$env:LARP_DATA_DIR = Join-Path $here 'data'
$env:LARP_FRAME_RATE = $opt['frame_rate']
$env:LARP_DLSS_PATH = Join-Path $bin 'dlss'
$env:LARP_FSR_PATH = Join-Path $bin 'fsr'
$env:LARP_DS_TRIGGERS = '1'
$env:LARP_PROMPTS = 'auto'
$env:LARP_TRAINER = '1'
# larp-rtx: no log line is made unless options.ini says log = on (then logs\play.log).
if ($opt['log'] -eq 'on') { $env:LARP_LOG = 'info' }
# Optional: uncomment to enable HDR10 output:
# $env:LARP_HDR = '1'

# Your own overrides, as LarpCity 1.3.1's launcher takes them, kept across updates (an UPDATE
# package never replaces them): user.env beside options.ini, one NAME=value per line (as
# LARP_D3D12_DRED=1; # or ; starts a comment line, an empty value removes the variable), read
# after options.ini; then user.ps1 from the same folder, if there is one, run in this script.
$userEnv = Join-Path $here 'user.env'
if (Test-Path -LiteralPath $userEnv) {
    foreach ($line in Get-Content -LiteralPath $userEnv) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#') -or $t.StartsWith(';')) { continue }
        $k, $v = $t -split '=', 2
        $k = $k.Trim()
        if ($null -eq $v -or $k -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { Write-Warning "${userEnv}: skipped, not NAME=value: $line"; continue }
        $v = $v.Trim()
        if ($v.Length -ge 2 -and $v.StartsWith('"') -and $v.EndsWith('"')) { $v = $v.Substring(1, $v.Length - 2) }
        if ($v) { Set-Item -LiteralPath "env:$k" -Value $v } else { Remove-Item -LiteralPath "env:$k" -ErrorAction SilentlyContinue }
        Write-Host "user.env: $k$(if ($v) { " = $v" } else { ' removed' })"
    }
}
$userPs1 = Join-Path $here 'user.ps1'
if (Test-Path -LiteralPath $userPs1) {
    Write-Host 'user.ps1: run'
    . $userPs1
}

$logs = Join-Path $here 'logs'
New-Item -ItemType Directory -Force $env:LARP_CACHE_DIR, $env:LARP_DATA_DIR, $logs | Out-Null
$log = Join-Path $logs 'play.log'
Set-Location $here
$args_ = @('run', "`"$title`"", '--execute')
if ($SeriesS) { $args_ += @('--console', 'series-s') }
if ($opt['stream_budget'] -ne 'default') { $args_ += @('--stream-budget', $opt['stream_budget']) }
$args_ += '--'
if (-not $Intro) { $args_ += '-skipToIIS' }
# LarpRTX build line
$buildFile = Join-Path $here 'BUILD.txt'
if (Test-Path -LiteralPath $buildFile) { Write-Host ((Get-Content -LiteralPath $buildFile -TotalCount 1) + ' - github.com/cixxwastaken/larp-rtx (LarpRTX: an unofficial fork of larp by LarpCity)') }
Write-Host "game: $title, as an Xbox Series $(if ($SeriesS) { 'S' } else { 'X' })"
Write-Host "options.ini: $($opt['frame_rate']) frames a second, stream budget $($opt['stream_budget'])"
if ($opt['log'] -eq 'on') { Write-Host "log:  $log" } else { Write-Host 'log:  off (log = on in options.ini writes logs\play.log)' }
if ($opt['log'] -eq 'on') {
    $p = Start-Process -FilePath (Join-Path $bin 'larp.exe') -ArgumentList $args_ -NoNewWindow -PassThru `
        -RedirectStandardOutput $log -RedirectStandardError "$log.err"
} else {
    $p = Start-Process -FilePath (Join-Path $bin 'larp.exe') -ArgumentList $args_ -NoNewWindow -PassThru
}
$null = $p.Handle
$p.WaitForExit()
if ($opt['log'] -eq 'on') {
    Get-Content "$log.err" | Add-Content $log
    Remove-Item -LiteralPath "$log.err"
}
Write-Host "exit $($p.ExitCode)"
exit $p.ExitCode
