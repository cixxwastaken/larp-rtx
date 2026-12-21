# larp-rtx: Windows Defender, offered once. Dot-sourced by launch.ps1 before the game starts.
#
# Defender's real-time protection checks the files a program opens and writes. larp.exe writes
# gigabytes of translated shaders into cache\ and reads the game's large files, and each one is
# scanned: CPU time taken from the game, stutter while shaders are made, and VIrage benchmark runs
# marked `contaminated` (over 15% CPU from other programs while it measures).
#
# A process exclusion for larp.exe makes Defender skip the files larp.exe itself opens, wherever
# they are (cache\, the game folder, a VIrage run's data folder). The files stay checked when any
# other program writes or opens them (a download, a copy, Explorer), and larp.exe itself is still
# scanned when it is started. Only an administrator can add an exclusion, so nothing is changed
# without asking: this asks once, and a yes opens one Windows administrator (UAC) prompt.
#
# A yes that worked is kept in defender-excluded.txt beside options.ini, with larp.exe's path
# (Windows shows exclusions only to administrators, so this file is how the launcher knows); moving
# the folder asks again for the new path. A no is kept in defender-declined.txt (delete it to be
# asked again). options.ini `defender = off` skips the check. Not asked when Defender's real-time
# protection is off or another antivirus runs instead. Undo: Windows Security > Virus & threat
# protection > Manage settings > Exclusions, or the Remove-MpPreference line in defender-excluded.txt.

# Whether Defender's real-time protection is on (readable without administrator rights). $false
# when it is off, replaced by another antivirus, or its status cannot be read.
function Test-LarpDefenderActive {
    try {
        $s = Get-MpComputerStatus -ErrorAction Stop
        return [bool]($s.AMServiceEnabled -and $s.RealTimeProtectionEnabled)
    } catch { return $false }
}

# A PowerShell single-quoted literal of $s (a path with ' in it stays one path).
function ConvertTo-LarpPsLiteral([string]$s) { "'" + $s.Replace("'", "''") + "'" }

# The command the administrator prompt runs: add the exclusion, or show why not and wait for a key.
function Get-LarpDefenderCommand([string]$exe, [string]$verb = 'Add') {
    $lit = ConvertTo-LarpPsLiteral $exe
    "try { $verb-MpPreference -ExclusionProcess $lit -ErrorAction Stop } catch { Write-Host `$_.Exception.Message; Read-Host 'Press Enter to close'; exit 1 }"
}

# Runs $command in an elevated PowerShell (one UAC prompt) and returns its exit code, or $null when
# the prompt was refused. Encoded, so no quoting of the path can break it.
function Invoke-LarpElevated([string]$command) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
    try {
        $p = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
            -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded -Verb RunAs -Wait -PassThru
        return $p.ExitCode
    } catch { return $null }
}

# Called by launch.ps1. $mode: ask | off.
function Invoke-LarpDefenderCheck([string]$bin, [string]$here, [string]$mode) {
    if ($mode -eq 'off') { return }
    $declined = Join-Path $here 'defender-declined.txt'
    if (Test-Path -LiteralPath $declined) { return }
    $exe = [IO.Path]::GetFullPath((Join-Path $bin 'larp.exe'))
    $done = Join-Path $here 'defender-excluded.txt'
    if ((Test-Path -LiteralPath $done) -and ((Get-Content -LiteralPath $done -TotalCount 1) -eq $exe)) { return }
    if (-not (Test-LarpDefenderActive)) { return }

    Write-Host ''
    Write-Host 'Windows Defender scans every file larp.exe writes and reads: the shader cache (gigabytes) and the'
    Write-Host "game's files. That takes CPU from the game, adds stutter while shaders are made, and can get VIrage"
    Write-Host 'benchmark runs marked "contaminated". LarpRTX can ask Defender to skip the files larp.exe itself opens'
    Write-Host '(a process exclusion for larp.exe). Files are still scanned when any other program writes or opens'
    Write-Host 'them, and larp.exe itself when it starts. Windows asks for administrator rights once.'
    $a = Read-Host '    Add the exclusion for larp.exe? [Y/n] (Enter = Yes, n = never ask again)'
    if ($a -match '^\s*n') {
        Set-Content -LiteralPath $declined -Encoding UTF8 -Value @(
            "Declined $(Get-Date -Format 'yyyy-MM-dd HH:mm'): no Windows Defender exclusion for $exe.",
            'Delete this file to be asked again at the next start.'
        )
        Write-Host '    Left as it is. Delete defender-declined.txt to be asked again.'
        return
    }
    $code = Invoke-LarpElevated (Get-LarpDefenderCommand $exe 'Add')
    if ($null -eq $code) {
        Write-Host '    Not changed: the administrator prompt was refused. You will be asked again at the next start.'
        return
    }
    if ($code -ne 0) {
        Write-Host "    Not changed (exit $code; a policy may manage Defender here). You will be asked again at the next start."
        return
    }
    Set-Content -LiteralPath $done -Encoding UTF8 -Value @(
        $exe,
        "Added $(Get-Date -Format 'yyyy-MM-dd HH:mm'): Windows Defender process exclusion for the path above.",
        'Undo: Windows Security > Virus & threat protection > Manage settings > Exclusions, or in an',
        'administrator PowerShell:',
        "Remove-MpPreference -ExclusionProcess $(ConvertTo-LarpPsLiteral $exe)"
    )
    Write-Host '    Done: Defender skips the files larp.exe opens. Undo it in Windows Security > Exclusions.'
}
