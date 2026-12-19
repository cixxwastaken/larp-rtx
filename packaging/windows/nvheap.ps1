# larp-rtx: NVIDIA's shader heap, offered once. Dot-sourced by launch.ps1 before the game starts.
#
# NVIDIA's driver keeps the compiled code of every pipeline in a heap of 512 MiB unless a driver
# profile says otherwise. With LarpRTX's many pipelines that default can end in the error 0x887A0005
# (the card stops answering and Windows removes it). `larp.exe nv-profile --mb <size>` gives larp.exe
# a larger heap in a driver profile of its own ("Larp (shader heap)"); `larp.exe nv-profile --remove`
# takes that profile away again.
#
# NVIDIA lets only an administrator change driver profiles, so nothing is changed without asking:
# when the heap of larp.exe is still the driver's 512 MiB, this asks once whether to raise it, and a
# yes opens one Windows administrator (UAC) prompt. A no is kept in nv-heap-declined.txt beside
# options.ini (delete the file to be asked again). options.ini `nv_heap = off` skips the check.
#
# Size: 2048 MiB on cards with 8 GB of memory or more, 1024 MiB on smaller ones (the two sizes
# nv-profile offers). Not an NVIDIA card, no NVIDIA driver, or a heap that could not be read: nothing
# is asked and the game starts as before.

# The shader heap of larp.exe in MiB as the driver reports it (512 when no profile sets one), or
# $null when it could not be read (not NVIDIA, no driver, a refused query).
function Get-LarpNvHeapMb([string]$exe) {
    $ErrorActionPreference = 'Continue'
    try {
        $rows = & $exe nv-profile 2>$null
        if ($LASTEXITCODE -ne 0) { return $null }
    } catch { return $null }
    $name = [IO.Path]::GetFileName($exe)
    $row = @($rows | Where-Object { $_ -like "${name}:*" }) | Select-Object -First 1
    if (-not $row) { return $null }
    if ($row -match 'shader heap (\d+) MiB') { return [int]$Matches[1] }
    if ($row -match 'shader heap not set') { return 512 }
    $null
}

# The heap size to offer: 2048 MiB with 8 GB of card memory or more, 1024 MiB below (or unknown).
function Get-LarpNvHeapSize {
    $ErrorActionPreference = 'Continue'
    $smi = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
    if (Test-Path -LiteralPath $smi) {
        try {
            $mib = (& $smi --query-gpu=memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1)
            if ($mib -and [int]$mib.Trim() -ge 7680) { return 2048 }
        } catch {}
    }
    1024
}

# Called by launch.ps1. $mode: ask | off.
function Invoke-LarpNvHeapCheck([string]$bin, [string]$here, [string]$mode) {
    if ($mode -eq 'off') { return }
    $declined = Join-Path $here 'nv-heap-declined.txt'
    if (Test-Path -LiteralPath $declined) { return }
    $exe = Join-Path $bin 'larp.exe'
    $have = Get-LarpNvHeapMb $exe
    if ($null -eq $have -or $have -ge 1024) { return }

    $mb = Get-LarpNvHeapSize
    Write-Host ''
    Write-Host "NVIDIA's shader heap for larp.exe is the driver's default, $have MiB. That can end in the error"
    Write-Host "0x887A0005 (the card stops answering). LarpRTX can give larp.exe $mb MiB in a driver profile of"
    Write-Host 'its own. Windows asks for administrator rights once; larp.exe nv-profile --remove undoes it.'
    $a = Read-Host "    Raise it to $mb MiB? [Y/n] (Enter = Yes, n = never ask again)"
    if ($a -match '^\s*n') {
        Set-Content -LiteralPath $declined -Encoding UTF8 -Value @(
            "Declined $(Get-Date -Format 'yyyy-MM-dd HH:mm'): NVIDIA shader heap left at $have MiB.",
            'Delete this file to be asked again at the next start, or raise it yourself from an',
            "administrator prompt: `"$exe`" nv-profile --mb $mb"
        )
        Write-Host '    Left as it is. Delete nv-heap-declined.txt to be asked again.'
        return
    }
    # The administrator window stays open only when nv-profile fails, so its message can be read.
    $cmd = "`"`"$exe`" nv-profile --mb $mb || pause`""
    try {
        $p = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/c', $cmd -Verb RunAs -Wait -PassThru
    } catch {
        Write-Host '    Not changed: the administrator prompt was refused. You will be asked again at the next start.'
        return
    }
    $now = Get-LarpNvHeapMb $exe
    if ($null -ne $now -and $now -ge 1024) {
        Write-Host "    Done: shader heap $now MiB for larp.exe."
    } else {
        Write-Host "    Not changed (nv-profile exit $($p.ExitCode)). You will be asked again at the next start."
    }
}
