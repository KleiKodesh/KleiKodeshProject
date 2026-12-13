# App launcher checks, run by silent-install-e2e.ps1 in Windows PowerShell 5.1 (KitveiHakodeshLib is net48).
#   -Mode console    as the standard user, service not registered: EnsureRunningAsync must spawn the
#                    installed console copy (no admin prompt). Writes the result to -Out.
#   -Mode opensetup  OpenSetupForService: missing setup, launch with --manage, already open, again after exit.
param([Parameter(Mandatory)][string]$Dll, [Parameter(Mandatory)][string]$Mode, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
$lines = New-Object System.Collections.Generic.List[string]
function Say([string]$s) { $lines.Add($s); Write-Host $s }
try {
    Add-Type -Path $Dll
    $L = [KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher]
    if ($Mode -eq 'console') {
        Say "user $env:USERNAME; installedExe=$($L::InstalledExecutable()); registered=$($L::IsRegistered())"
        $launcher = New-Object KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher 'KitveiHakodesh'
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $launcher.EnsureRunningAsync([Threading.CancellationToken]::None).GetAwaiter().GetResult()
        Say "EnsureRunningAsync returned after $($sw.ElapsedMilliseconds) ms"
        Say "pipe=$(Test-Path '\\.\pipe\KitveiHakodesh')"
        foreach ($p in Get-Process KitveiHakodeshService -ErrorAction SilentlyContinue) { Say "process=$($p.Id) $($p.Path)" }
        Start-Sleep -Seconds 2
    } else {
        $setup = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'KleiKodesh\KleiKodeshSetup.exe'
        $record = 'C:\Users\Public\kk-fake-setup.txt'
        Remove-Item $setup, $record -ErrorAction SilentlyContinue
        $detail = $null
        Say "available(missing)=$($L::IsSetupAvailable())"
        $code = $L::OpenSetupForService([ref]$detail); Say "missing: code=$code detail=$detail"
        New-Item -ItemType Directory -Force (Split-Path $setup) | Out-Null
        $src = 'class P { static void Main(string[] a) { System.IO.File.AppendAllText(@"C:\Users\Public\kk-fake-setup.txt", System.Environment.CommandLine + " | cwd " + System.Environment.CurrentDirectory + "\r\n"); System.Threading.Thread.Sleep(8000); } }'
        Set-Content "$env:TEMP\fake.cs" $src
        & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /out:$setup "$env:TEMP\fake.cs" | Out-Null
        Say "available(present)=$($L::IsSetupAvailable())"
        $code = $L::OpenSetupForService([ref]$detail); Say "first: code=$code detail=$detail"
        $code = $L::OpenSetupForService([ref]$detail); Say "second: code=$code detail=$detail"
        Start-Sleep -Seconds 10
        $code = $L::OpenSetupForService([ref]$detail); Say "after-exit: code=$code detail=$detail"
        Start-Sleep -Seconds 9
        Get-Content $record | ForEach-Object { Say "launched: $_" }
        Remove-Item $setup
        Remove-Item (Split-Path $setup) -ErrorAction SilentlyContinue
    }
} catch {
    Say "ERROR $($_.Exception.GetType().FullName): $($_.Exception.Message) $($_.Exception.InnerException)"
}
Set-Content $Out $lines
