# Stops every process whose exe lives under one of the given folders, so a build can
# overwrite its files (the app, the dev service, WebView2 children it started from there).
# Called by the build (KitveiHakodesh.targets, KitveiHakodeshLib.csproj). Never fails the build.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Folders)

$roots = $Folders | Where-Object { $_ } | ForEach-Object {
    try { [System.IO.Path]::GetFullPath($_).TrimEnd('\') + '\' } catch { }
}
if (-not $roots) { exit 0 }

$self = $PID
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ProcessId -ne $self } |
    ForEach-Object {
        $proc = $_
        foreach ($root in $roots) {
            if ($proc.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
                try {
                    Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
                    Write-Host "[build] stopped $($proc.Name) (pid $($proc.ProcessId)) - it locked $root"
                } catch {
                    Write-Host "[build] could not stop $($proc.Name) (pid $($proc.ProcessId)): $($_.Exception.Message)"
                }
                break
            }
        }
    }
exit 0
