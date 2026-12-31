# Another program's window, for a check in which the user leaves the app's: a page the rig opens in the app's browser is no window on the screen and takes no focus from it.
# Run beside the check (spawn, -STA). It says "ready" once it can show itself at once; a line on its input: it takes the foreground and says "there <whether it has it>"; the next line, or the input's end:
# it closes, and Windows gives the foreground to the window behind it.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class OtherWindow {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
}
'@
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Another program'; $form.Width = 300; $form.Height = 200; $form.TopMost = $true; $form.ShowInTaskbar = $true
$handle = $form.Handle
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
if ($null -eq [Console]::In.ReadLine()) { exit 0 }
$form.Show()
$isThere = $false
for ($i = 0; $i -lt 20 -and -not $isThere; $i++) {
  # (Windows lets a process take the foreground after a key of its own)
  [OtherWindow]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [OtherWindow]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  [void][OtherWindow]::SetForegroundWindow($handle); $form.Activate()
  [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20
  $isThere = [OtherWindow]::GetForegroundWindow() -eq $handle
}
[Console]::Out.WriteLine("there $isThere"); [Console]::Out.Flush()
$next = [Console]::In.ReadLineAsync()
while (-not $next.IsCompleted) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 }
$form.Close()
