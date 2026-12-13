# Helpers for no-admin-check.yml: VHDs (diskpart + Storage cmdlets) and runs as a standard user (scheduled task).
function Invoke-Diskpart([string[]]$lines) {
    $f = Join-Path $env:RUNNER_TEMP "dp-$([guid]::NewGuid().ToString('N')).txt"
    $lines | Set-Content $f -Encoding ascii
    diskpart /s $f | Out-Null
    if ($LASTEXITCODE) { throw "diskpart failed: $($lines -join '; ')" }
}
function New-Vhd([string]$path, [string]$fs, [string]$letter, [string]$label) {
    Invoke-Diskpart @("create vdisk file=`"$path`" maximum=64 type=expandable", "select vdisk file=`"$path`"", 'attach vdisk', 'convert mbr', 'create partition primary', "format fs=$fs quick label=$label", "assign letter=$letter")
    Write-Host "VHD $path ($fs) at $($letter):"
}
function Dismount-Vhd([string]$path) { Invoke-Diskpart @("select vdisk file=`"$path`"", 'detach vdisk') }
function Mount-Vhd([string]$path, [string]$letter) {
    Invoke-Diskpart @("select vdisk file=`"$path`"", 'attach vdisk')
    Start-Sleep -Seconds 2
    $disk = Get-DiskImage -ImagePath $path | Get-Disk
    $part = Get-Partition -DiskNumber $disk.Number | Where-Object Type -ne 'Reserved' | Select-Object -First 1
    if ($part.DriveLetter -and "$($part.DriveLetter)" -ne $letter) { $part | Remove-PartitionAccessPath -AccessPath "$($part.DriveLetter):\" }
    if ("$($part.DriveLetter)" -ne $letter) { Set-Partition -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber -NewDriveLetter $letter }
}

$script:StdUser = 'kkuser'
$script:StdPass = 'Kk!' + [guid]::NewGuid().ToString('N').Substring(0, 16)
function Initialize-StandardUser {
    if (Get-LocalUser $script:StdUser -ErrorAction SilentlyContinue) { net user $script:StdUser $script:StdPass | Out-Null; return }
    net user $script:StdUser $script:StdPass /add /y | Out-Null
    $inf = Join-Path $env:RUNNER_TEMP 'rights.inf'
    secedit /export /cfg $inf /areas USER_RIGHTS | Out-Null
    $sid = (New-Object System.Security.Principal.NTAccount($script:StdUser)).Translate([System.Security.Principal.SecurityIdentifier]).Value
    $lines = Get-Content $inf
    if ($lines -match '^SeBatchLogonRight') { $lines = $lines -replace '^(SeBatchLogonRight\s*=.*)$', "`$1,*$sid" } else { $lines = $lines -replace '^\[Privilege Rights\]$', "[Privilege Rights]`r`nSeBatchLogonRight = *$sid" }
    Set-Content $inf $lines -Encoding Unicode
    secedit /configure /db (Join-Path $env:RUNNER_TEMP 'rights.sdb') /cfg $inf /areas USER_RIGHTS | Out-Null
}
# Runs exe with arguments as the standard user; prints its output; true when it exited 0.
function Invoke-AsStandardUser([string]$exe, [string]$arguments, [string]$what, [int]$minutes) {
    Initialize-StandardUser
    Write-Host "`n### $what (as $script:StdUser, not admin)"
    $out = "C:\Users\Public\kkrun-$([guid]::NewGuid().ToString('N')).txt"
    $cmd = "/s /c `"`"$exe`" $arguments > `"$out`" 2>&1 && echo exit=0 >> `"$out`" || echo exit=1 >> `"$out`"`""
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $cmd
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes ($minutes + 5))
    Register-ScheduledTask -TaskName kkrun -Action $action -Settings $settings -User $script:StdUser -Password $script:StdPass -RunLevel Limited -Force | Out-Null
    Start-ScheduledTask -TaskName kkrun; Start-Sleep 1
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ((Get-ScheduledTask -TaskName kkrun).State -eq 'Running' -and $sw.Elapsed.TotalMinutes -lt $minutes) { Start-Sleep 2 }
    $timedOut = (Get-ScheduledTask -TaskName kkrun).State -eq 'Running'
    if ($timedOut) { Stop-ScheduledTask -TaskName kkrun; Write-Host "TIMED OUT after $minutes min" }
    Unregister-ScheduledTask -TaskName kkrun -Confirm:$false
    $text = @(Get-Content $out -ErrorAction SilentlyContinue)
    $text | ForEach-Object { Write-Host $_ }
    return (-not $timedOut) -and ($text -match '^exit=0').Count -gt 0
}
