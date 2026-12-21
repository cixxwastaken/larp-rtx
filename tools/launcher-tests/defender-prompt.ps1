# Tests the launcher's Windows Defender prompt (packaging/windows/defender.ps1) with fakes for Defender,
# the UAC call and the answer: nothing is changed on the machine.
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/launcher-tests/defender-prompt.ps1 -Script packaging/windows/defender.ps1
param([string]$Script)
$ErrorActionPreference = 'Stop'
. $Script
$fails = 0
function Check([string]$name, [bool]$ok) { if ($ok) { "ok   $name" } else { "FAIL $name"; $script:fails++ } }

# Fakes for the three outside pieces.
$script:active = $true; $script:answer = ''; $script:asked = 0; $script:elevated = @(); $script:code = 0
function Test-LarpDefenderActive { $script:active }
function Read-Host($p) { $script:asked++; $script:answer }
function Invoke-LarpElevated([string]$c) { $script:elevated += $c; $script:code }
function Write-Host { }

function New-Case {
    $root = Join-Path ([IO.Path]::GetTempPath()) ("larp-def-" + [guid]::NewGuid())
    $bin = Join-Path $root "It's a `$(x) & 50%\bin"
    New-Item -ItemType Directory -Force $bin | Out-Null
    $script:asked = 0; $script:elevated = @(); $script:code = 0; $script:active = $true; $script:answer = ''
    @{ root = $root; bin = $bin; here = (Split-Path -Parent $bin); exe = [IO.Path]::GetFullPath((Join-Path $bin 'larp.exe')) }
}

$c = New-Case; Invoke-LarpDefenderCheck $c.bin $c.here 'off'
Check 'off: not asked' ($asked -eq 0 -and $elevated.Count -eq 0)

$c = New-Case; $active = $false; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
Check 'Defender off: not asked' ($asked -eq 0)

$c = New-Case; $answer = 'n'; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
Check 'no: declined file, no UAC' ((Test-Path (Join-Path $c.here 'defender-declined.txt')) -and $elevated.Count -eq 0)
$asked = 0; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
Check 'no: not asked again' ($asked -eq 0)

$c = New-Case; $answer = ''; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
$doneFile = Join-Path $c.here 'defender-excluded.txt'
Check 'yes: one UAC call' ($elevated.Count -eq 1)
Check 'yes: done file names larp.exe' ((Test-Path $doneFile) -and ((Get-Content $doneFile -TotalCount 1) -eq $c.exe))
$asked = 0; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
Check 'yes: not asked again' ($asked -eq 0)
Set-Content $doneFile 'D:\Old\Larp\bin\larp.exe'; $asked = 0; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
Check 'moved folder: asked again' ($asked -eq 1)

$c = New-Case; $code = $null; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
Check 'UAC refused: no files' (-not (Test-Path (Join-Path $c.here 'defender-excluded.txt')) -and -not (Test-Path (Join-Path $c.here 'defender-declined.txt')))
$c = New-Case; $code = 1; Invoke-LarpDefenderCheck $c.bin $c.here 'ask'
Check 'failed add: no done file' (-not (Test-Path (Join-Path $c.here 'defender-excluded.txt')))

# The path survives quoting: the literal evaluates back to the same path, and the command parses.
$p = "C:\Games\It's a `$(Write-Output pwned) & 50%\bin\larp.exe"
$lit = ConvertTo-LarpPsLiteral $p
Check 'literal round-trips' ((Invoke-Expression $lit) -eq $p)
$cmd = Get-LarpDefenderCommand $p 'Add'
$errs = $null; [void][Management.Automation.PSParser]::Tokenize($cmd, [ref]$errs)
Check 'command parses' ($errs.Count -eq 0)
Check 'command adds a process exclusion' ($cmd -like "*Add-MpPreference -ExclusionProcess $lit -ErrorAction Stop*")

"$fails failed"
exit $fails
