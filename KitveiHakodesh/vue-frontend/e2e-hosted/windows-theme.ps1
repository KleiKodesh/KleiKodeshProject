# Switches Windows' app theme as Settings does: the registry value, then the broadcast every window hears. Prints the theme before.
param([ValidateSet('light', 'dark')][string]$Theme)
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null }
$before = (Get-ItemProperty $key).AppsUseLightTheme
Set-ItemProperty $key -Name AppsUseLightTheme -Type DWord -Value ([int]($Theme -eq 'light'))
Add-Type -Namespace Kh -Name Win -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint msg, System.IntPtr wParam, string lParam, uint flags, uint timeout, out System.IntPtr result);
'@
$result = [IntPtr]::Zero
[void][Kh.Win]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [IntPtr]::Zero, 'ImmersiveColorSet', 2, 2000, [ref]$result)
if ($before -eq 0) { 'dark' } else { 'light' }
