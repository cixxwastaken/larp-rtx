# LarpRTX version check and updater. launch.ps1 calls Invoke-LarpUpdateCheck at every start (what it
# does is set by `update_check` in options.ini); update.cmd runs this file on its own to check and
# install now.
#
# The check asks GitHub's public API for the newest release of the LarpRTX repository (one request, no
# account, nothing about this PC sent beyond what any web request carries) and compares its tag with
# the first line of BUILD.txt. An update downloads that release's UPDATE zip, checks its SHA-256
# against the digest GitHub lists for it, saves every file it will replace under
# update-backup\<old version>\ and then extracts the zip over this folder. data\, cache\,
# game-dir.txt, options.ini, controls.ini, user.env, user.ps1, mods\ and logs\ are never touched.
#
# Usage (update.cmd hands its arguments on):
#   update.cmd                 check, and if a newer version is out, ask whether to install it
#   update.cmd -Yes            check and install without asking
#   update.cmd -CheckOnly      only say whether a newer version is out
#   update.cmd -ZipPath <zip>  install from a downloaded UPDATE zip (checked against -Sha256 if given)
param([switch]$Yes, [switch]$CheckOnly, [string]$ZipPath, [string]$Sha256)

$LarpRtxRepo = 'cixxwastaken/larp-rtx'
# Files and folders that are yours: an update never writes, replaces or deletes them.
$LarpKeep = @('data', 'cache', 'logs', 'mods', 'mfg', 'update-backup', 'game-dir.txt', 'options.ini',
    'controls.ini', 'user.env', 'user.ps1', 'settings.ini')

function Get-LarpInstalledVersion([string]$here) {
    $b = Join-Path $here 'BUILD.txt'
    if (-not (Test-Path -LiteralPath $b)) { return $null }
    $line = Get-Content -LiteralPath $b -TotalCount 1
    if ($line -match '\bv(\d+)\.(\d+)\.(\d+)\b') { return [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])" }
    $null
}

function Get-LarpLatestRelease([int]$timeoutSec = 5) {
    # TLS 1.2 for Windows PowerShell 5.1, whose default may still be TLS 1.0.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $headers = @{ 'User-Agent' = 'LarpRTX-launcher'; 'Accept' = 'application/vnd.github+json' }
    $r = Invoke-RestMethod -Uri "https://api.github.com/repos/$LarpRtxRepo/releases/latest" -Headers $headers -TimeoutSec $timeoutSec -UseBasicParsing
    if ($r.tag_name -notmatch '^v?(\d+)\.(\d+)\.(\d+)$') { throw "the newest release's tag is not a version: $($r.tag_name)" }
    $asset = @($r.assets | Where-Object { $_.name -like '*-windows-UPDATE.zip' }) | Select-Object -First 1
    [pscustomobject]@{
        Version = [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])"
        Tag     = $r.tag_name
        Url     = $r.html_url
        Zip     = if ($asset) { $asset.browser_download_url } else { $null }
        ZipName = if ($asset) { $asset.name } else { $null }
        ZipSize = if ($asset) { [int64]$asset.size } else { 0 }
        Sha256  = if ($asset -and $asset.digest -match '^sha256:([0-9a-fA-F]{64})$') { $Matches[1].ToUpperInvariant() } else { $null }
    }
}

function Install-LarpUpdateZip([string]$here, [string]$zip, [string]$sha256, [string]$oldVersion) {
    $running = Get-Process larp -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($here + '\', 'OrdinalIgnoreCase') }
    if ($running) { throw 'larp is running from this folder: close the game first' }
    if ($sha256) {
        $got = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
        if ($got -ne $sha256.ToUpperInvariant()) { throw "the download's SHA-256 is $got, GitHub lists ${sha256}: not installed" }
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        # The UPDATE zip holds Larp\... plus INSTALL-UPDATE.txt at its top: only Larp\ is installed.
        $entries = @($z.Entries | Where-Object { $_.FullName -like 'Larp/*' -and -not $_.FullName.EndsWith('/') })
        if ($entries.Count -eq 0 -or -not ($entries | Where-Object { $_.FullName -eq 'Larp/bin/larp.exe' })) {
            throw "$zip is no LarpRTX UPDATE zip (no Larp/bin/larp.exe in it)"
        }
        $backup = Join-Path $here "update-backup\$oldVersion"
        $root = [IO.Path]::GetFullPath($here).TrimEnd('\') + '\'
        $plan = foreach ($e in $entries) {
            $rel = $e.FullName.Substring(5) -replace '/', '\'
            $top = ($rel -split '\\')[0]
            if ($LarpKeep -contains $top) { continue }
            $dst = [IO.Path]::GetFullPath((Join-Path $here $rel))
            if (-not $dst.StartsWith($root, 'OrdinalIgnoreCase')) { throw "unsafe path in the zip: $($e.FullName)" }
            [pscustomobject]@{ Entry = $e; Rel = $rel; Dst = $dst }
        }
        # Back up first, all of it, so a failed extract can be undone by hand.
        foreach ($p in $plan) {
            if (Test-Path -LiteralPath $p.Dst) {
                $b = Join-Path $backup $p.Rel
                New-Item -ItemType Directory -Force (Split-Path -Parent $b) | Out-Null
                Copy-Item -LiteralPath $p.Dst -Destination $b -Force
            }
        }
        foreach ($p in $plan) {
            New-Item -ItemType Directory -Force (Split-Path -Parent $p.Dst) | Out-Null
            [IO.Compression.ZipFileExtensions]::ExtractToFile($p.Entry, $p.Dst, $true)
        }
        Write-Host "Installed $($plan.Count) files. The files they replaced are in $backup"
    } finally { $z.Dispose() }
}

function Install-LarpUpdate([string]$here, $rel, [string]$oldVersion) {
    if (-not $rel.Zip) { throw "release $($rel.Tag) has no UPDATE zip: get it from $($rel.Url)" }
    if (-not $rel.Sha256) { throw "GitHub lists no SHA-256 for $($rel.ZipName): not installed; get it from $($rel.Url)" }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) "larp-rtx-update-$([guid]::NewGuid().ToString('N'))"
    New-Item -ItemType Directory -Force $tmp | Out-Null
    try {
        $file = Join-Path $tmp $rel.ZipName
        Write-Host ("Downloading {0} ({1:N1} MB)..." -f $rel.ZipName, ($rel.ZipSize / 1MB))
        $old = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'  # PS 5.1's progress bar slows downloads a lot
        try { Invoke-WebRequest -Uri $rel.Zip -OutFile $file -UseBasicParsing -Headers @{ 'User-Agent' = 'LarpRTX-launcher' } }
        finally { $ProgressPreference = $old }
        Install-LarpUpdateZip $here $file $rel.Sha256 $oldVersion
    } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}

# Called by launch.ps1 before the game starts. $mode: off | notify | ask | auto.
# Returns $true when an update was installed (the launcher then starts again with the new files).
# Any failure (no network, GitHub down, repository gone) is one line and the game starts as it is.
function Invoke-LarpUpdateCheck([string]$here, [string]$mode) {
    if ($mode -eq 'off') { return $false }
    $have = Get-LarpInstalledVersion $here
    if (-not $have) { return $false }
    try { $rel = Get-LarpLatestRelease } catch { Write-Host "update check: could not reach GitHub ($($_.Exception.Message)); starting this version"; return $false }
    if ($rel.Version -le $have) { Write-Host "update check: v$have is the newest LarpRTX"; return $false }
    Write-Host ''
    Write-Host "*** A newer LarpRTX is out: $($rel.Tag) (this folder has v$have) ***" -ForegroundColor Yellow
    Write-Host "    What changed: $($rel.Url)"
    if ($mode -eq 'notify') {
        Write-Host '    Run update.cmd to install it, or set update_check = ask in options.ini to be asked here.'
        Write-Host ''
        return $false
    }
    if ($mode -eq 'ask') {
        Write-Host '    Your saves, settings, shader cache and options stay as they are; replaced files are backed up.'
        $a = Read-Host "    Update now? [Y/n] (Enter = Yes, n = start v$have as it is)"
        if ($a -and $a.Trim() -notmatch '^(y|yes)$') { Write-Host "    Not now: starting v$have."; Write-Host ''; return $false }
    }
    try {
        Install-LarpUpdate $here $rel "v$have"
        Write-Host "Updated to $($rel.Tag)." -ForegroundColor Green
        Write-Host ''
        return $true
    } catch {
        Write-Host "update failed: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host "Starting v$have as it is."
        Write-Host ''
        return $false
    }
}

# Run on its own (update.cmd), not dot-sourced by launch.ps1.
if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    $here = Split-Path -Parent $PSScriptRoot
    $have = Get-LarpInstalledVersion $here
    if (-not $have) { throw "no version in $(Join-Path $here 'BUILD.txt')" }
    if ($ZipPath) {
        Install-LarpUpdateZip $here (Resolve-Path -LiteralPath $ZipPath).Path $Sha256 "v$have"
        exit 0
    }
    $rel = Get-LarpLatestRelease 15
    if ($rel.Version -le $have) { Write-Host "v$have is the newest LarpRTX ($($rel.Url))"; exit 0 }
    Write-Host "A newer LarpRTX is out: $($rel.Tag) (this folder has v$have). What changed: $($rel.Url)"
    if ($CheckOnly) { exit 0 }
    if (-not $Yes) {
        $a = Read-Host 'Update now? [Y/n]'
        if ($a -and $a.Trim() -notmatch '^(y|yes)$') { Write-Host 'Nothing changed.'; exit 0 }
    }
    Install-LarpUpdate $here $rel "v$have"
    Write-Host "Updated to $($rel.Tag)."
}
