# Silent install never asks for admin: end-to-end on a GitHub runner (no-admin-check.yml).
#   -NewSetup  setup exe built from this commit (repacked over a release's payload)
#   -OldSetup  the release's own setup (before the fix): makes the admin install that registers the service
# Runs the silent install as a STANDARD local user (scheduled task with that user's password) and as the
# runner's admin, watches every process start (WMI Win32_ProcessStartTrace), and checks exit code, time,
# files, service registration and setup.log. Prints everything; exits 1 on any failure.
param([Parameter(Mandatory)][string]$NewSetup, [Parameter(Mandatory)][string]$OldSetup)
$ErrorActionPreference = 'Stop'
$script:failures = 0
$TimeoutSec = 300
$ServiceName = 'KitveiHakodeshSvc'
$ServiceKey = "HKLM:\SYSTEM\CurrentControlSet\Services\$ServiceName"

function Check([bool]$ok, [string]$what) {
    if ($ok) { Write-Host "  ok   $what" } else { Write-Host "  FAIL $what"; $script:failures++ }
}
function Section([string]$name) { Write-Host ""; Write-Host "=== $name ===" }

function ImagePath { (Get-ItemProperty $ServiceKey -Name ImagePath -ErrorAction SilentlyContinue).ImagePath }
function ServiceRegistered { Test-Path $ServiceKey }

# ── Standard user ──
$User = 'kkstd'
$Pass = 'Kk!' + [guid]::NewGuid().ToString('N').Substring(0, 16)
Section 'Standard user'
net user $User $Pass /add /y | Out-Null
$admins = (Get-LocalGroupMember -Group Administrators | ForEach-Object Name) -join ', '
Write-Host "  created $User; Administrators group: $admins"
Check (-not ($admins -match "\\$User$")) "$User is not an administrator"
# Task Scheduler's password logon needs 'Log on as a batch job'.
$inf = Join-Path $env:RUNNER_TEMP 'rights.inf'
secedit /export /cfg $inf /areas USER_RIGHTS | Out-Null
$lines = Get-Content $inf
$sid = (New-Object System.Security.Principal.NTAccount($User)).Translate([System.Security.Principal.SecurityIdentifier]).Value
if ($lines -match '^SeBatchLogonRight') { $lines = $lines -replace '^(SeBatchLogonRight\s*=.*)$', "`$1,*$sid" }
else { $lines = $lines -replace '^\[Privilege Rights\]$', "[Privilege Rights]`r`nSeBatchLogonRight = *$sid" }
Set-Content $inf $lines -Encoding Unicode
secedit /configure /db (Join-Path $env:RUNNER_TEMP 'rights.sdb') /cfg $inf /areas USER_RIGHTS | Out-Null
$UserLocal = "C:\Users\$User\AppData\Local"
$uac = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' -ErrorAction SilentlyContinue
Write-Host "  UAC: EnableLUA=$($uac.EnableLUA) ConsentPromptBehaviorAdmin=$($uac.ConsentPromptBehaviorAdmin) ConsentPromptBehaviorUser=$($uac.ConsentPromptBehaviorUser)"

# ── Process watcher ──
function Start-Watch {
    Get-EventSubscriber -ErrorAction SilentlyContinue | Unregister-Event -ErrorAction SilentlyContinue
    Get-Event -ErrorAction SilentlyContinue | Remove-Event -ErrorAction SilentlyContinue
    Register-CimIndicationEvent -ClassName Win32_ProcessStartTrace -SourceIdentifier pst | Out-Null
    Register-CimIndicationEvent -Query "SELECT * FROM __InstanceCreationEvent WITHIN 0.2 WHERE TargetInstance ISA 'Win32_Process'" -SourceIdentifier pcl | Out-Null
}
function Stop-Watch {
    Start-Sleep -Milliseconds 800
    $names = @(Get-Event -SourceIdentifier pst -ErrorAction SilentlyContinue | ForEach-Object { $_.SourceEventArgs.NewEvent.ProcessName })
    $cmds = @(Get-Event -SourceIdentifier pcl -ErrorAction SilentlyContinue | ForEach-Object { $t = $_.SourceEventArgs.NewEvent.TargetInstance; "$($t.Name): $($t.CommandLine)" })
    Unregister-Event pst; Unregister-Event pcl
    Get-Event -ErrorAction SilentlyContinue | Remove-Event
    $interesting = $names | Where-Object { $_ -notmatch '^(conhost|WmiPrvSE|svchost|taskhostw|backgroundTaskHost|RuntimeBroker|dllhost|sppsvc|SearchProtocolHost|SearchFilterHost|smartscreen|CompatTelRunner|MpCmdRun|git|wermgr|powershell|pwsh)\.exe$' }
    Write-Host "  processes started: $(($interesting | Sort-Object -Unique) -join ', ')"
    $cmds | Where-Object { $_ -match 'KleiKodesh|KitveiHakodesh|sc(\.exe)? |cmd\.exe|consent' } | ForEach-Object { Write-Host "    cmd: $_" }
    [pscustomobject]@{ Names = $names; Commands = $cmds }
}
function Assert-NoElevation($watch, [string]$what) {
    Check (-not ($watch.Names -contains 'consent.exe')) "$($what): no consent.exe (UAC prompt) appeared"
    Check (-not ($watch.Names -contains 'sc.exe')) "$($what): no sc.exe (service removal) started"
    Check (-not ($watch.Names -contains 'KitveiHakodeshService.exe')) "$($what): KitveiHakodeshService.exe never started (no --install)"
    Check (-not ($watch.Commands -match '--install|sc (stop|delete)')) "$($what): no '--install' / 'sc delete' command line"
}

# ── Runs ──
function Read-Shared([string]$path) {
    try {
        $fs = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite,Delete')
        try { (New-Object IO.StreamReader($fs)).ReadToEnd() } finally { $fs.Dispose() }
    } catch { $null }
}

# Runs setup and returns exit code, seconds and the setup.log lines it added (read while it runs: an
# uninstall deletes the folder that holds the log).
function Invoke-Setup([string]$exe, [string[]]$arguments, [string]$localAppData, [switch]$AsStandardUser) {
    $log = Join-Path $localAppData 'KleiKodesh\setup.log'
    $start = (Read-Shared $log); $startLen = if ($start) { $start.Length } else { 0 }
    $seen = $start
    $sw = [Diagnostics.Stopwatch]::StartNew()
    if ($AsStandardUser) {
        $action = New-ScheduledTaskAction -Execute $exe -Argument ($arguments -join ' ')
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries
        Register-ScheduledTask -TaskName kksetup -Action $action -Settings $settings -User $User -Password $Pass -RunLevel Limited -Force | Out-Null
        Start-ScheduledTask -TaskName kksetup
        Start-Sleep -Milliseconds 500
        while ((Get-ScheduledTask -TaskName kksetup).State -eq 'Running' -and $sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
            $now = Read-Shared $log; if ($now) { $seen = $now }; Start-Sleep -Milliseconds 100
        }
        $timedOut = (Get-ScheduledTask -TaskName kksetup).State -eq 'Running'
        if ($timedOut) { Stop-ScheduledTask -TaskName kksetup }
        $code = (Get-ScheduledTaskInfo -TaskName kksetup).LastTaskResult
        Unregister-ScheduledTask -TaskName kksetup -Confirm:$false
    } else {
        $p = Start-Process $exe -ArgumentList $arguments -PassThru
        while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
            $now = Read-Shared $log; if ($now) { $seen = $now }; Start-Sleep -Milliseconds 100
        }
        $timedOut = -not $p.HasExited
        if ($timedOut) { $p.Kill() } else { $p.WaitForExit() }
        $code = $p.ExitCode
    }
    $now = Read-Shared $log; if ($now) { $seen = $now }
    $added = if ($seen -and $seen.Length -ge $startLen) { $seen.Substring($startLen) } else { $seen }
    $secs = [math]::Round($sw.Elapsed.TotalSeconds, 1)
    Write-Host "  exit code $code after $secs s$(if ($timedOut) { ' (TIMED OUT, killed)' })"
    Write-Host "  --- setup.log (this run) ---"
    ($added -split "`r?`n") | Where-Object { $_ } | ForEach-Object { Write-Host "    $_" }
    [pscustomobject]@{ Code = $code; Seconds = $secs; TimedOut = $timedOut; Log = "$added" }
}

function Assert-Installed([string]$localAppData, [string]$what) {
    $dir = Join-Path $localAppData 'KleiKodesh'
    foreach ($f in 'KitveiHakodeshService\KitveiHakodeshService.exe', 'KleiKodesh.vsto', 'KitveiHakodesh\pdfjs-dist-res\build\pdf.worker.min.mjs', 'TypingTutor\index.html') {
        Check (Test-Path (Join-Path $dir $f)) "$($what): $f installed"
    }
    $n = @(Get-ChildItem $dir -Recurse -File -ErrorAction SilentlyContinue).Count
    Write-Host "  $n files under $dir"
}

$installArgs = @('--silent', '--lang', 'en')
$uninstallArgs = @('--silent', '--uninstall', '--lang', 'en')

# 1. Fresh silent install, standard user, service not registered.
Section '1. Fresh silent install as standard user'
Check (-not (ServiceRegistered)) 'service not registered before'
Start-Watch
$r = Invoke-Setup $NewSetup $installArgs $UserLocal -AsStandardUser
$w = Stop-Watch
Check (-not $r.TimedOut -and $r.Code -eq 0) "exits with 0 within $TimeoutSec s ($($r.Seconds) s, code $($r.Code))"
Assert-NoElevation $w 'fresh install'
Check (-not (ServiceRegistered)) "service $ServiceName NOT registered"
Check ($r.Log -match 'silent: service registration skipped') "log: 'silent: service registration skipped'"
Check ($r.Log -match '(?m)^.*done\s*$') "log: done"
Assert-Installed $UserLocal 'fresh install'

# 2. Silent update over the existing install, standard user.
Section '2. Silent update over the existing install as standard user'
Start-Watch
$r = Invoke-Setup $NewSetup $installArgs $UserLocal -AsStandardUser
$w = Stop-Watch
Check (-not $r.TimedOut -and $r.Code -eq 0) "exits with 0 within $TimeoutSec s ($($r.Seconds) s, code $($r.Code))"
Assert-NoElevation $w 'update'
Check (-not (ServiceRegistered)) "service still not registered"
Check ($r.Log -match 'silent: service registration skipped') "log: 'silent: service registration skipped'"
Assert-Installed $UserLocal 'update'

# 3. Admin install with the released setup (registers the service), then the new silent setup over it.
Section '3. Admin: released setup registers the service (positive control for the watcher)'
Start-Watch
$r = Invoke-Setup $OldSetup $installArgs $env:LOCALAPPDATA
$w = Stop-Watch
Write-Host "  old setup exit code $($r.Code); service registered: $(ServiceRegistered)"
if (-not (ServiceRegistered)) {
    Write-Host '  old setup did not register it: registering with the installed exe --install'
    & (Join-Path $env:LOCALAPPDATA 'KleiKodesh\KitveiHakodeshService\KitveiHakodeshService.exe') --install | Out-Host
} else {
    Check ($w.Names -contains 'KitveiHakodeshService.exe') 'watcher saw the released setup start KitveiHakodeshService.exe (--install)'
}
Check (ServiceRegistered) 'service registered by the admin install'
$imageBefore = ImagePath
Write-Host "  ImagePath: $imageBefore"
Start-Service $ServiceName; (Get-Service $ServiceName).WaitForStatus('Running', '00:00:30')
Check ((Get-Service $ServiceName).Status -eq 'Running') 'service runs'

Section '3b. Admin: new silent setup over the registered, running service'
Start-Watch
$r = Invoke-Setup $NewSetup $installArgs $env:LOCALAPPDATA
$w = Stop-Watch
Check (-not $r.TimedOut -and $r.Code -eq 0) "exits with 0 within $TimeoutSec s ($($r.Seconds) s, code $($r.Code))"
Assert-NoElevation $w 'admin silent update'
Check ((ServiceRegistered) -and (ImagePath) -eq $imageBefore) 'registration kept, ImagePath unchanged'
Check ($r.Log -match 'silent: service registration skipped') "log: 'silent: service registration skipped'"
Start-Service $ServiceName; (Get-Service $ServiceName).WaitForStatus('Running', '00:00:30')
Check ((Get-Service $ServiceName).Status -eq 'Running') 'service starts after the update (keeps working)'
Check (Test-Path '\\.\pipe\KitveiHakodesh') 'service pipe answers'

# 4. Standard user silent update while the service is registered (and running).
Section '4. Standard user silent update while the service is registered'
Start-Watch
$r = Invoke-Setup $NewSetup $installArgs $UserLocal -AsStandardUser
$w = Stop-Watch
Check (-not $r.TimedOut -and $r.Code -eq 0) "exits with 0 within $TimeoutSec s ($($r.Seconds) s, code $($r.Code))"
Assert-NoElevation $w 'standard user, service registered'
Check ((ServiceRegistered) -and (ImagePath) -eq $imageBefore) 'registration untouched'
Check ($r.Log -match 'silent: service registration skipped') "log: 'silent: service registration skipped'"
Start-Service $ServiceName; (Get-Service $ServiceName).WaitForStatus('Running', '00:00:30')
Check ((Get-Service $ServiceName).Status -eq 'Running') 'service still starts'

# 5. Silent uninstall, standard user.
Section '5. Silent uninstall as standard user'
Start-Watch
$r = Invoke-Setup $NewSetup $uninstallArgs $UserLocal -AsStandardUser
$w = Stop-Watch
Check (-not $r.TimedOut -and $r.Code -eq 0) "exits with 0 within $TimeoutSec s ($($r.Seconds) s, code $($r.Code))"
Assert-NoElevation $w 'standard user uninstall'
Check ($r.Log -match 'silent: service registration left in place') "log: 'silent: service registration left in place'"
Check (ServiceRegistered) 'service registration left in place'
Start-Sleep -Seconds 10
Check (-not (Test-Path (Join-Path $UserLocal 'KleiKodesh\KitveiHakodeshService\KitveiHakodeshService.exe'))) "standard user's files removed"

# 6. Silent uninstall, admin (owner of the registered service's exe).
Section '6. Silent uninstall as admin'
$copy = Join-Path $env:RUNNER_TEMP 'setup-uninstall.exe'; Copy-Item $NewSetup $copy
Start-Watch
$r = Invoke-Setup $copy $uninstallArgs $env:LOCALAPPDATA
$w = Stop-Watch
Check (-not $r.TimedOut -and $r.Code -eq 0) "exits with 0 within $TimeoutSec s ($($r.Seconds) s, code $($r.Code))"
Assert-NoElevation $w 'admin uninstall'
Check ($r.Log -match 'silent: service registration left in place') "log: 'silent: service registration left in place'"
Check ((ServiceRegistered) -and (ImagePath) -eq $imageBefore) 'service registration left in place (points at the removed exe)'

Write-Host ""
if ($script:failures) { Write-Host "SILENT INSTALL E2E: $($script:failures) FAILURE(S)"; exit 1 }
Write-Host 'SILENT INSTALL E2E: PASS'
