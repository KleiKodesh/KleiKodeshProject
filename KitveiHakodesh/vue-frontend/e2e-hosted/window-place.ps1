# The app's windows on screen, as JSON (issue #462): every visible window of the process with no owner (a new one may
# have no title yet) and a window's size, its maximized state and its free place. `seen` is where it is now (a snapped window's
# is apart from its free place). -Handle with -Place x,y,w,h [-Maximized] first places that one.
# Usage: window-place.ps1 -HostPid <pid> [-Handle <window> -Place x,y,w,h [-Maximized]]
param([Parameter(Mandatory)][int]$HostPid, [long]$Handle = 0, [string]$Place = '', [switch]$Maximized)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class PlaceWindows {
  [StructLayout(LayoutKind.Sequential)] public struct Placement { public int Length, Flags, Show, MinX, MinY, MaxX, MaxY, Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Box box);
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
if ($Handle) {
  $window = [IntPtr]$Handle
  $x, $y, $width, $height = $Place.Split(',') | ForEach-Object { [int]$_ }
  [void][PlaceWindows]::ShowWindow($window, 9)
  [void][PlaceWindows]::SetWindowPos($window, [IntPtr]::Zero, $x, $y, $width, $height, 0x14)
  if ($Maximized) { [void][PlaceWindows]::ShowWindow($window, 3) }
  Start-Sleep -Milliseconds 700
}
$told = foreach ($window in $windows) {
  $p = New-Object PlaceWindows+Placement
  $p.Length = [Runtime.InteropServices.Marshal]::SizeOf($p)
  [void][PlaceWindows]::GetWindowPlacement($window, [ref]$p)
  $seen = New-Object PlaceWindows+Box
  [void][PlaceWindows]::GetWindowRect($window, [ref]$seen)
  @{ handle = [long]$window; title = [PlaceWindows]::Title($window); maximized = [PlaceWindows]::IsZoomed($window); left = $p.Left; top = $p.Top; width = $p.Right - $p.Left; height = $p.Bottom - $p.Top; seen = "$($seen.Left),$($seen.Top) $($seen.Right - $seen.Left)x$($seen.Bottom - $seen.Top)" }
}
ConvertTo-Json -Compress -InputObject @($told)
