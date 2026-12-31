# Another program's window, for a check in which the user leaves the app's: a page the rig opens in the app's browser is no window on the screen and takes no focus from it.
# Run beside the check (spawn, -STA). The app's window (its process has a Hebrew name: the only one on the runner) gets the foreground first, so that the browser in it has the system's own focus and is told
# when it goes: the rig's focus alone is the browser's. It says "ready <whether the app has it>" once it can show itself at once; a line on its input: it takes the foreground and says "there <whether it has it>"; the next line, or the input's end:
# it closes, and Windows gives the foreground to the window behind it.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class OtherWindow {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  // (Windows lets a process take the foreground after a key of its own)
  public static bool Front(IntPtr window) {
    keybd_event(0x11, 0, 0, UIntPtr.Zero); keybd_event(0x11, 0, 2, UIntPtr.Zero);
    SetForegroundWindow(window);
    return GetForegroundWindow() == window;
  }
}
'@
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Another program'; $form.Width = 300; $form.Height = 200; $form.TopMost = $true; $form.ShowInTaskbar = $true
$handle = $form.Handle
$app = (Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match '[^ -~]' } | Select-Object -First 1).MainWindowHandle
$isApp = $false
for ($i = 0; $i -lt 20 -and $app -and -not $isApp; $i++) { $isApp = [OtherWindow]::Front($app); Start-Sleep -Milliseconds 50 }
Start-Sleep -Milliseconds 300
[Console]::Out.WriteLine("ready $isApp"); [Console]::Out.Flush()
if ($null -eq [Console]::In.ReadLine()) { exit 0 }
$form.Show()
$isThere = $false
for ($i = 0; $i -lt 20 -and -not $isThere; $i++) {
  [void][OtherWindow]::Front($handle); $form.Activate()
  [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20
  $isThere = [OtherWindow]::GetForegroundWindow() -eq $handle
}
[Console]::Out.WriteLine("there $isThere"); [Console]::Out.Flush()
$next = [Console]::In.ReadLineAsync()
while (-not $next.IsCompleted) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 }
$form.Close()
