# The taskbar jump list as Windows saves it (issue #467): the app's own TaskbarJumpList (the built KitveiHakodeshLib.dll)
# writes a history group and workspace tasks for this process, and the file Windows keeps for it must hold them all.
# Windows PowerShell 5.1 (.NET Framework, as the app). Usage: jump-list-check.ps1 -HostDir <the rig's host folder>
param([Parameter(Mandatory)][string]$HostDir)
$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms')
$lib = [Reflection.Assembly]::LoadFrom((Join-Path $HostDir 'KitveiHakodeshLib.dll'))
$jump = $lib.GetType('KitveiHakodeshLib.TaskbarJumpList', $true)
$itemType = $lib.GetType('KitveiHakodeshLib.TaskbarJumpList+Item', $true)
$recentLink = $lib.GetType('KitveiHakodeshLib.RecentLocationLink', $true)
$workspaceLink = $lib.GetType('KitveiHakodeshLib.WorkspaceLink', $true)

function Items($links) {
  $array = [Array]::CreateInstance($itemType, @($links).Count)
  $i = 0
  foreach ($link in $links) {
    $item = [Activator]::CreateInstance($itemType)
    $item.Arguments = $link; $item.Title = "title $i"
    $array.SetValue($item, $i); $i++
  }
  , $array
}

$workspaceId = [string][char]0x05D0 + ' b/1'
$workspace = $workspaceLink.GetMethod('For').Invoke($null, @($workspaceId))
$parsed = $workspaceLink.GetMethod('TryParse').Invoke($null, @($workspace))
if ($parsed.WorkspaceId -cne $workspaceId) { throw "the workspace link does not read back: $workspace" }
if ($recentLink.GetMethod('TryParse').Invoke($null, @($workspace))) { throw 'a workspace link reads as a history link' }

# Ten history items fill every place Windows gives the groups by default.
$recents = 0..9 | ForEach-Object { $recentLink.GetMethod('For').Invoke($null, @("jumpcheck-$_")) }
$jump.GetProperty('Enabled').SetValue($null, $true)
$folder = Join-Path $env:APPDATA 'Microsoft\Windows\Recent\CustomDestinations'
$started = (Get-Date).AddSeconds(-2)
[void]$jump.GetMethod('Set').Invoke($null, @('Recent', (Items $recents), (Items @($workspace))))

$saved = Get-ChildItem $folder -Filter *.customDestinations-ms -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -ge $started }
$text = ''
foreach ($file in $saved) {
  $bytes = [IO.File]::ReadAllBytes($file.FullName)
  # UTF-16 text may start at an odd offset
  $text += [Text.Encoding]::Unicode.GetString($bytes) + [Text.Encoding]::Unicode.GetString($bytes, 1, $bytes.Length - 1)
}
if (-not $text.Contains($workspace)) { throw "the workspace is not in the saved jump list ($(@($saved).Count) files)" }
$found = @($recents | Where-Object { $text.Contains($_) }).Count
if ($found -ne 10) { throw "only $found of 10 history items are in the saved jump list" }
"10 history items and the workspace task saved"
