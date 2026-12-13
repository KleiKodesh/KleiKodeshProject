# Silent install never asks for admin: end-to-end on a GitHub runner (no-admin-check.yml).
#   -NewSetup  setup exe built from this commit (repacked over a release's payload)
#   -OldSetup  the release's own setup (before the fix): makes the admin install that registers the service
# Runs the silent install as a STANDARD local user (scheduled task with that user's password) and as the
# runner's admin, watches every process start (WMI Win32_ProcessStartTrace), and checks exit code, time,
# files, service registration and setup.log. Prints everything; exits 1 on any failure.
param([Parameter(Mandatory)][string]$NewSetup, [Parameter(Mandatory)][string]$OldSetup, [string]$LauncherDll)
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
    Start-Sleep -Seconds 3   # WMI start events can lag a few seconds
    $events = @(Get-Event -SourceIdentifier pst -ErrorAction SilentlyContinue | ForEach-Object { $_.SourceEventArgs.NewEvent })
    $names = @($events | ForEach-Object { $_.ProcessName })
    $pidName = @{}; foreach ($e in $events) { $pidName[[int]$e.ProcessID] = $e.ProcessName }
    $parents = @($events | ForEach-Object {
        $pp = [int]$_.ParentProcessID
        $pn = if ($pidName.ContainsKey($pp)) { $pidName[$pp] } else { (Get-Process -Id $pp -ErrorAction SilentlyContinue).ProcessName }
        "$($_.ProcessName)<-$pn($pp)" })
    $cmds = @(Get-Event -SourceIdentifier pcl -ErrorAction SilentlyContinue | ForEach-Object { $t = $_.SourceEventArgs.NewEvent.TargetInstance; "$($t.Name): $($t.CommandLine)" })
    Unregister-Event pst; Unregister-Event pcl
    Get-Event -ErrorAction SilentlyContinue | Remove-Event
    $interesting = $names | Where-Object { $_ -notmatch '^(conhost|WmiPrvSE|svchost|taskhostw|backgroundTaskHost|RuntimeBroker|dllhost|sppsvc|SearchProtocolHost|SearchFilterHost|smartscreen|CompatTelRunner|MpCmdRun|git|wermgr|powershell|pwsh)\.exe$' }
    Write-Host "  processes started: $(($interesting | Sort-Object -Unique) -join ', ')"
    $cmds | Where-Object { $_ -match 'KleiKodesh|KitveiHakodesh|sc(\.exe)? |cmd\.exe|consent' } | ForEach-Object { Write-Host "    cmd: $_" }
    $parents | Where-Object { $_ -match '^(KitveiHakodeshService|consent|sc|cmd)\.exe' } | ForEach-Object { Write-Host "    parent: $_" }
    [pscustomobject]@{ Names = $names; Commands = $cmds; Parents = $parents }
}
function Assert-NoElevation($watch, [string]$what) {
    Check (-not ($watch.Names -contains 'consent.exe')) "$($what): no consent.exe (UAC prompt) appeared"
    # Setup removes the service as cmd.exe /C sc ...: an sc.exe under cmd or setup is setup's. Others are Windows' own
    # (svchost: Windows Update on a fresh runner) or this script's (pwsh), whose start events can arrive late.
    Check (-not ($watch.Parents -match '^sc\.exe<-(cmd|KleiKodeshSetup|setup)')) "$($what): setup started no sc.exe (service removal)"
    # The SCM may start the registered service itself (services.exe parent); setup must never start it.
    Check (-not ($watch.Parents -match '^KitveiHakodeshService\.exe<-(?!services\b)')) "$($what): setup never started KitveiHakodeshService.exe (no --install)"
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
    # An uninstall deletes the folder that holds the log a moment after it exits: read it through a
    # hard link outside that folder (same file, survives the delete).
    if ($arguments -contains '--uninstall' -and (Test-Path $log)) {
        $link = "C:\Users\Public\kk-log-$([guid]::NewGuid().ToString('N')).txt"
        New-Item -ItemType HardLink -Path $link -Target $log | Out-Null
        $log = $link
    }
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

# 2b/2c. The app's launcher (KitveiHakodeshLib, this commit): never asks for admin.
if ($LauncherDll) {
    $libDir = 'C:\Users\Public\kklib'
    New-Item -ItemType Directory -Force $libDir | Out-Null
    Copy-Item (Join-Path (Split-Path $LauncherDll) '*') $libDir -Recurse -Force
    $dll = Join-Path $libDir (Split-Path $LauncherDll -Leaf)
    $checker = 'C:\Users\Public\launcher-check.ps1'
    Copy-Item (Join-Path $PSScriptRoot 'launcher-check.ps1') $checker -Force

    Section '2b. App launcher as standard user, service not registered: console copy, no prompt'
    $out = 'C:\Users\Public\kk-launcher-console.txt'; Remove-Item $out -ErrorAction SilentlyContinue
    Start-Watch
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File $checker -Dll $dll -Mode console -Out $out"
    Register-ScheduledTask -TaskName kklauncher -Action $action -User $User -Password $Pass -RunLevel Limited -Force | Out-Null
    Start-ScheduledTask -TaskName kklauncher; Start-Sleep -Milliseconds 500
    while ((Get-ScheduledTask -TaskName kklauncher).State -eq 'Running' -and $sw.Elapsed.TotalSeconds -lt 180) { Start-Sleep -Milliseconds 200 }
    $timedOut = (Get-ScheduledTask -TaskName kklauncher).State -eq 'Running'
    if ($timedOut) { Stop-ScheduledTask -TaskName kklauncher }
    Unregister-ScheduledTask -TaskName kklauncher -Confirm:$false
    $w = Stop-Watch
    $res = @(Get-Content $out -ErrorAction SilentlyContinue)
    $res | ForEach-Object { Write-Host "    $_" }
    Check (-not $timedOut) 'launcher run finished in time'
    Check (-not ($res -match '^ERROR')) 'EnsureRunningAsync succeeded'
    Check ($res -contains 'pipe=True') 'service pipe listening'
    Check (@($res -match "^process=\d+ C:\\Users\\$User\\AppData\\Local\\KleiKodesh\\KitveiHakodeshService\\KitveiHakodeshService.exe$").Count -ge 1) "console copy runs from $User's install folder"
    Check (-not ($w.Names -contains 'consent.exe')) 'no consent.exe (UAC prompt)'
    Check (-not ($w.Commands -match '--install|sc (stop|delete|create)')) "no '--install' / sc command line"
    Check (-not (ServiceRegistered)) 'service still not registered'
    Get-Process KitveiHakodeshService -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2

    Section '2c. Open setup (--manage) from the app'
    $out = 'C:\Users\Public\kk-launcher-setup.txt'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $checker -Dll $dll -Mode opensetup -Out $out | Out-Null
    $res = @(Get-Content $out -ErrorAction SilentlyContinue)
    $res | ForEach-Object { Write-Host "    $_" }
    Check (-not ($res -match '^ERROR')) 'open-setup run without errors'
    Check ($res -contains 'available(missing)=False') 'IsSetupAvailable false when setup is missing'
    Check (@($res -match '^missing: code=SetupMissing detail=Setup was not found at .+KleiKodesh\\KleiKodeshSetup\.exe\.$').Count -eq 1) 'missing setup -> SetupMissing with the path'
    Check ($res -contains 'available(present)=True') 'IsSetupAvailable true when setup exists'
    Check ($res -contains 'first: code= detail=') 'first call starts setup (null code)'
    Check (@($res -match '^second: code=SetupAlreadyOpen').Count -eq 1) 'second call while open -> SetupAlreadyOpen'
    Check ($res -contains 'after-exit: code= detail=') 'after setup exits it can be opened again'
    $launched = @($res -match '^launched: ')
    Check ($launched.Count -eq 2) "setup started exactly twice ($($launched.Count))"
    Check (@($launched | Where-Object { $_ -match 'KleiKodeshSetup\.exe"? +--manage \| cwd .+\\KleiKodesh$' }).Count -eq 2) 'started with --manage in the install folder'
}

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
$pipeUp = $false; for ($i = 0; $i -lt 60 -and -not $pipeUp; $i++) { $pipeUp = Test-Path '\\.\pipe\KitveiHakodesh'; if (-not $pipeUp) { Start-Sleep -Milliseconds 500 } }
Check $pipeUp 'service pipe listening'
Write-Host "  service recovery settings:"; sc.exe qfailure $ServiceName | ForEach-Object { Write-Host "    $_" }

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
# Word's .NET shadow copies of the add-in (forum report: left after uninstall). Planted like
# Word leaves them; a foreign one beside them must survive.
$dl3 = Join-Path $env:LOCALAPPDATA 'assembly\dl3\E2ETEST.AAA\E2ETEST.BBB'
$planted = @('5ab53057\0ec804fa_7c88dd01\KleiKodesh.DLL', '3f23a2a9\a559236c_b487dd01\KitveiHakodeshLib.DLL') | ForEach-Object { Join-Path $dl3 $_ }
$foreign = Join-Path $dl3 '11111111\22222222_33333333\SomeoneElse.DLL'
$installUrl = 'file:///' + ((Join-Path $env:LOCALAPPDATA 'KleiKodesh') -replace '\\', '/')
foreach ($f in $planted + $foreign) {
    New-Item -ItemType Directory -Force (Split-Path $f) | Out-Null
    Set-Content $f 'x'
    # Same shape as .NET writes: UTF-16LE "Name, version, , file:///<path>".
    $origin = if ($f -eq $foreign) { 'file:///C:/Other/SomeoneElse.DLL' } else { "$installUrl/$(Split-Path $f -Leaf)" }
    [IO.File]::WriteAllText((Join-Path (Split-Path $f) '__AssemblyInfo__.ini'), "X, 1.0.0.0, , $origin", [Text.Encoding]::Unicode)
}
Start-Watch
$r = Invoke-Setup $copy $uninstallArgs $env:LOCALAPPDATA
$w = Stop-Watch
Check (-not $r.TimedOut -and $r.Code -eq 0) "exits with 0 within $TimeoutSec s ($($r.Seconds) s, code $($r.Code))"
Assert-NoElevation $w 'admin uninstall'
Check ($r.Log -match 'silent: service registration left in place') "log: 'silent: service registration left in place'"
Check ((ServiceRegistered) -and (ImagePath) -eq $imageBefore) 'service registration left in place (points at the removed exe)'
foreach ($f in $planted) { Check (-not (Test-Path (Split-Path $f))) "shadow copy removed: $(Split-Path $f -Leaf)" }
Check (Test-Path $foreign) 'foreign shadow copy kept'
Remove-Item -Recurse -Force (Join-Path $env:LOCALAPPDATA 'assembly\dl3\E2ETEST.AAA') -ErrorAction SilentlyContinue

Write-Host ""
if ($script:failures) { Write-Host "SILENT INSTALL E2E: $($script:failures) FAILURE(S)"; exit 1 }
Write-Host 'SILENT INSTALL E2E: PASS'
