# The published setup and the portable app on an old Windows, in the virtual machine only.
# "before": .NET 4.8 is not installed yet, the setup must say so. "after": everything the app needs is
# (WebView2, the VSTO runtime; never the Visual C++ redistributable: the app ships its runtime, Windows 10+).
# PowerShell 2 (Windows 7). Every step is a line in app-steps.txt; pictures are taken by the host
# when a shot-<name>.txt appears in the shared folder.
param([string]$when)
$out = 'C:\OEM\out'; $app = 'C:\OEM\app'; $share = '\\host.lan\Data'
$setupLog = Join-Path $env:LOCALAPPDATA 'KleiKodesh\setup.log'

function Send { cmd /c "xcopy /y /q /i $out $share > nul 2>&1" }
function Step([string]$text) { $line = (Get-Date -Format 'HH:mm:ss') + '  ' + $text; $line; Add-Content "$out\app-steps.txt" $line; Send }
function Shot([string]$name) { Set-Content "$share\shot-$name.txt" 'now' -ErrorAction SilentlyContinue; Start-Sleep 35 }

# Runs a program to its end; a box it stops on is pictured, then the program is closed.
function Run([string]$name, [string]$exe, [string]$arguments, [int]$seconds) {
    try { $p = [Diagnostics.Process]::Start($exe, $arguments) }
    catch { Step "$name did not start: $($_.Exception.Message)"; return }
    if ($p.WaitForExit($seconds * 1000)) { Step ("$name ended, exit code {0} (0x{0:X8})" -f $p.ExitCode); return }
    Step "$name still runs after $seconds seconds, window '$($p.MainWindowTitle)'"
    Shot $name
    try { $p.Kill() } catch { }
}

function SetupLog([string]$name) {
    if (Test-Path $setupLog) { Copy-Item $setupLog "$out\setup-$name.txt" -Force; Step "setup.log ($name) kept" }
    else { Step "no setup.log ($name)" }
}

if ($when -eq 'before') {
    Run 'setup-without-dotnet' "$app\KleiKodeshSetup.exe" '--silent --lang en' 90
    SetupLog 'without-dotnet'
    # The same in its window: what the user sees.
    Run 'setup-window-without-dotnet' "$app\KleiKodeshSetup.exe" '--lang en' 25
    return
}

Run 'webview2-setup' "$app\MicrosoftEdgeWebview2Setup.exe" '/silent /install' 600
Run 'vsto-runtime-setup' "$app\vstor_redist.exe" '/q /norestart' 400
Run 'setup' "$app\KleiKodeshSetup.exe" '--silent --lang en' 400
SetupLog 'with-dotnet'
Run 'setup-window' "$app\KleiKodeshSetup.exe" '--lang en' 25

foreach ($key in 'HKLM:\SOFTWARE\Wow6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}') {
    $v = (Get-ItemProperty $key -ErrorAction SilentlyContinue).pv
    if ($v) { Step "WebView2 version $v" }
}

Add-Type -Namespace Native -Name Kernel -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr LoadLibraryEx(string file, IntPtr zero, uint flags);
[DllImport("kernel32.dll")] public static extern uint SetErrorMode(uint mode);
'@

# Loads each native part of the service by itself: Windows' own answer for each.
function LoadParts([string]$name) {
    [void][Native.Kernel]::SetErrorMode(0x8003)
    foreach ($dll in @(Get-ChildItem "$app\portable\KitveiHakodeshService" -Recurse -Filter '*.dll')) {
        $h = [Native.Kernel]::LoadLibraryEx($dll.FullName, [IntPtr]::Zero, 8)
        $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($h -ne [IntPtr]::Zero) { Step "$name  $($dll.Name): loads" }
        else { Step "$name  $($dll.Name): FAILS, error $code, $((New-Object ComponentModel.Win32Exception $code).Message)" }
    }
    [void][Native.Kernel]::SetErrorMode(0)
}

function StopApp {
    Get-Process | Where-Object { $_.Path -like "$app\portable\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep 5
}

# The service alone (does its native code start here at all), then the app.
function TryApp([string]$name) {
    $service = @(Get-ChildItem "$app\portable" -Recurse -Filter 'KitveiHakodeshService.exe')[0]
    if ($service) { Run "$name-service-alone" $service.FullName '' 20 } else { Step 'no service exe in the portable app' }
    StopApp
    try { $started = [Diagnostics.Process]::Start("$app\portable\KitveiHakodesh.exe") } catch { Step "$name  the app did not start: $($_.Exception.Message)"; return }
    foreach ($wait in 30, 60) {
        Start-Sleep $wait
        $started.Refresh()
        if ($started.HasExited) { Step ("$name  the app ended, exit code {0} (0x{0:X8})" -f $started.ExitCode) } else { Step "$name  the app runs" }
        foreach ($p in @(Get-Process | Where-Object { $_.Path -like "$app\*" -or $_.ProcessName -eq 'WerFault' })) {
            Step "$name    process $($p.ProcessName) $([int]($p.WorkingSet64 / 1MB)) MB, window '$($p.MainWindowTitle)'"
        }
        Shot "$name-app-after-$wait"
    }
    StopApp
}

# No Visual C++ redistributable is installed here: the app ships the runtime its native parts need beside them
# (root CLAUDE.md, "Native DLLs ship beside the app"), so every part must load and the app must run as it is.
# The workflow fails on a part that FAILS or an app that ended or did not start.
LoadParts 'as-is'
TryApp 'as-is'

$n = 0
foreach ($log in @(Get-ChildItem "$app\portable" -Recurse -Include '*.log', '*error*.txt' | Where-Object { $_.Length -gt 0 -and $_.FullName -notlike '*EBWebView*' })) {
    $n++
    Copy-Item $log.FullName ("$out\applog-$n-" + $log.BaseName + '.txt')
}
Step "$n app logs kept"
cmd /c "wevtutil qe Application /c:25 /rd:true /f:text /q:`"*[System[(Level=1 or Level=2)]]`" > $out\events.txt 2>&1"
Step 'end'
