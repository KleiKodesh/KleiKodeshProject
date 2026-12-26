# The app's windows on screen, as JSON (issue #462): every visible window of the process with no owner (a new one may
# have no title yet) and a window's size, its maximized state and its free place. -Set normal|maximized first places the only one.
# Usage: window-place.ps1 -HostPid <pid> [-Set normal|maximized]
param([Parameter(Mandatory)][int]$HostPid, [ValidateSet('', 'normal', 'maximized')][string]$Set = '')
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class PlaceWindows {
  [StructLayout(LayoutKind.Sequential)] public struct Placement { public int Length, Flags, Show, MinX, MinY, MaxX, MaxY, Left, Top, Right, Bottom; }
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, System.Text.StringBuilder text, int most);
  public static string Title(IntPtr window) { var text = new System.Text.StringBuilder(200); GetWindowText(window, text, 200); return text.ToString(); }
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr window, ref Placement placement);
  public static IntPtr[] Of(uint wanted) {
    var found = new List<IntPtr>();
    EnumWindows((window, data) => {
      uint pid; GetWindowThreadProcessId(window, out pid);
      if (pid == wanted && IsWindowVisible(window) && GetWindow(window, 4) == IntPtr.Zero) {
        var p = new Placement(); p.Length = Marshal.SizeOf(p);
        if (GetWindowPlacement(window, ref p) && p.Right - p.Left > 300 && p.Bottom - p.Top > 200) found.Add(window);
      }
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
'@
$windows = @([PlaceWindows]::Of($HostPid))
if ($Set) {
  if ($windows.Count -ne 1) { throw "$($windows.Count) windows on screen, expected 1" }
  [void][PlaceWindows]::ShowWindow($windows[0], 9)
  [void][PlaceWindows]::SetWindowPos($windows[0], [IntPtr]::Zero, 60, 40, 860, 610, 0x14)
  if ($Set -eq 'maximized') { [void][PlaceWindows]::ShowWindow($windows[0], 3) }
  Start-Sleep -Milliseconds 700
}
$told = foreach ($window in $windows) {
  $p = New-Object PlaceWindows+Placement
  $p.Length = [Runtime.InteropServices.Marshal]::SizeOf($p)
  [void][PlaceWindows]::GetWindowPlacement($window, [ref]$p)
  @{ handle = [long]$window; title = [PlaceWindows]::Title($window); maximized = [PlaceWindows]::IsZoomed($window); left = $p.Left; top = $p.Top; width = $p.Right - $p.Left; height = $p.Bottom - $p.Top }
}
ConvertTo-Json -Compress -InputObject @($told)
