# The typing tutor's own setup (pack-payload --tutor-only), silent and in a sandbox (installer-ui.yml, and the
# tutor repository's release workflow): alone on a clean PC, and beside other installed products of ours, which
# must stay exactly as they are. Exits 1 on any failure.
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
$script:failed = $false
$root = Join-Path $env:RUNNER_TEMP "tutor-setup-$([guid]::NewGuid().ToString('N'))"
$test = 'HKCU:\Software\KleiKodeshSetupSandbox'
$state = "$test\Software\KleiKodesh"
$entry = "$test\Software\Microsoft\Windows\CurrentVersion\Uninstall\KleiKodesh"
function Check([bool]$ok, [string]$what) { if ($ok) { "ok   $what" } else { "FAIL $what"; $script:failed = $true } }
function Run([string]$exe, [string]$box, [string[]]$more) {
    $p = Start-Process $exe -ArgumentList (@('--sandbox', "`"$box`"", '--silent', '--lang', 'en') + $more) -Wait -PassThru
    $p.ExitCode
}
function Reset { Remove-Item $test -Recurse -Force -ErrorAction SilentlyContinue }

Reset
$box = "$root\alone"
Check ((Run $Setup $box) -eq 0) 'clean PC: exit 0'
Check (Test-Path "$box\Install\TypingTutor\index.html") 'tutor installed'
Check (Test-Path "$box\StartMenu\Klei Kodesh\Touch Typing.lnk") 'Start menu shortcut'
Check ((Get-ItemProperty $state).Products -eq 'tutor') 'only the tutor is listed'
Check ((Get-ItemProperty $entry).UninstallString -match '--uninstall') 'listed in Apps & features'
$installed = "$box\Install\KleiKodeshSetup.exe"
Check ((Get-Item $installed).Length -lt (Get-Item $Setup).Length) 'setup copy without files kept for Modify / Uninstall'
New-Item -ItemType Directory "$box\Desktop" -Force | Out-Null
Copy-Item "$box\StartMenu\Klei Kodesh\Touch Typing.lnk" "$box\Desktop\"
Check ((Run $Setup $box) -eq 0) 'update: exit 0'
Check (Test-Path "$box\Desktop\Touch Typing.lnk") 'update keeps the desktop shortcut'
Check ((Run $Setup $box '--uninstall') -eq 0) 'uninstall: exit 0'
Check (-not (Test-Path "$box\Install\TypingTutor")) 'tutor removed'
Check (-not (Test-Path $state)) 'saved state removed'

Reset
$box = "$root\beside"
$dir = "$box\Install"
New-Item -ItemType Directory "$dir\TypingTutor", "$dir\KitveiHakodeshService" -Force | Out-Null
$others = 'KleiKodesh.vsto', 'KleiKodeshSetup.exe', 'KitveiHakodeshService\KitveiHakodeshService.exe', 'mine.txt'
foreach ($f in $others) { Set-Content "$dir\$f" "theirs: $f" }
Set-Content "$dir\TypingTutor\index.html" 'old tutor'
New-Item $state, $entry -Force | Out-Null
Set-ItemProperty $state Products 'addin,kitvei,tutor'; Set-ItemProperty $state Version '9.8.7'
Set-ItemProperty $entry DisplayVersion '9.8.7'
$addin = "$test\Software\Microsoft\Office\Word\Addins\KleiKodesh"
New-Item $addin -Force | Out-Null
Set-ItemProperty $addin Manifest 'theirs'
# --clean and --manage too: they must never touch the others.
foreach ($more in @(), @('--clean'), @('--manage')) {
    Set-Content "$dir\TypingTutor\index.html" 'old tutor'
    $how = "beside the others $more"
    Check ((Run $Setup $box $more) -eq 0) "$($how): exit 0"
    Check ((Get-Content "$dir\TypingTutor\index.html" -Raw).Trim() -ne 'old tutor') "$($how): tutor updated"
    foreach ($f in $others) { Check ((Get-Content "$dir\$f" -ErrorAction SilentlyContinue) -eq "theirs: $f") "$($how): $f untouched" }
    Check ((Get-ItemProperty $addin -ErrorAction SilentlyContinue).Manifest -eq 'theirs') "$($how): Word add-in registration untouched"
    Check ((Get-ItemProperty $state).Products -eq 'addin,kitvei,tutor') "$($how): product list kept"
    Check ((Get-ItemProperty $state).Version -eq '9.8.7' -and (Get-ItemProperty $entry).DisplayVersion -eq '9.8.7') "$($how): version kept"
}
Set-ItemProperty $state Products 'addin'
Check ((Run $Setup $box) -eq 0) 'the tutor added to the add-in: exit 0'
Check ((Get-ItemProperty $state).Products -eq 'addin,tutor') 'the tutor joins the list'
Check (-not (Test-Path "$box\Desktop\Touch Typing.lnk")) 'no desktop shortcut nobody asked for'
# An old installer's install has no saved list; the add-in reads a missing one as "Kitvei Hakodesh is installed".
Remove-ItemProperty $state Products
Check ((Run $Setup $box) -eq 0) 'beside an install without a saved list: exit 0'
Check ($null -eq (Get-ItemProperty $state).Products) 'still no saved list'
Reset
if ($script:failed) { exit 1 }
