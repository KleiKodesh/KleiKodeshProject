# Drives the installed Word add-in in real Word (word-addin-live.yml): its commands through COMAddIns("KleiKodesh").Object, the
# keyboard and mouse as real input (SendInput). Windows PowerShell 5.1.
param([string]$Out = 'live')
$ErrorActionPreference = 'Stop'
$null = New-Item -ItemType Directory -Force $Out
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Live {
  [StructLayout(LayoutKind.Sequential)] public struct GUI { public int cb, flags; public IntPtr active, focus, capture, menu, move, caret; public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct KEY { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSE { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public MOUSE m; [FieldOffset(0)] public KEY k; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public U u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint t, ref GUI g);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr r);
  static string Class(IntPtr h) { var s = new StringBuilder(200); GetClassName(h, s, 200); return s.ToString(); }
  // the window that has the keyboard, with its parents
  public static string Focus() {
    var g = new GUI(); g.cb = Marshal.SizeOf(typeof(GUI));
    if (!GetGUIThreadInfo(0, ref g)) return "?";
    var names = new List<string>();
    for (var h = g.focus; h != IntPtr.Zero && names.Count < 14; h = GetParent(h)) names.Add(Class(h));
    var t = new StringBuilder(200); GetWindowText(GetForegroundWindow(), t, 200);
    return (names.Count == 0 ? "(none)" : string.Join(" < ", names)) + "   [front: " + t + "]";
  }
  public static bool InDocument() { return Focus().StartsWith("_WwG"); }
  static void Send(INPUT i) { if (SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))) != 1) throw new Exception("SendInput " + Marshal.GetLastWin32Error()); }
  public static void Key(ushort vk, bool up) { var i = new INPUT { type = 1 }; i.u.k = new KEY { vk = vk, flags = up ? 2u : 0u }; Send(i); }
  public static void Type(string s, int gap) { foreach (char c in s) { ushort vk = c == ' ' ? (ushort)32 : (ushort)char.ToUpper(c); Key(vk, false); Key(vk, true); Thread.Sleep(gap); } }
  public static void Click(int x, int y) { SetCursorPos(x, y); Thread.Sleep(80); foreach (uint f in new uint[] { 2, 4 }) { var i = new INPUT { type = 0 }; i.u.m = new MOUSE { flags = f }; Send(i); Thread.Sleep(40); } }
  // the longest time Word's window did not answer, over so many ms
  public static int Stall(IntPtr h, int ms) {
    int worst = 0; var all = Stopwatch.StartNew();
    while (all.ElapsedMilliseconds < ms) { var one = Stopwatch.StartNew(); IntPtr r; SendMessageTimeout(h, 0, IntPtr.Zero, IntPtr.Zero, 0, 20000, out r); worst = Math.Max(worst, (int)one.ElapsedMilliseconds); Thread.Sleep(50); }
    return worst;
  }
  [ComImport, Guid("00000016-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IOleMessageFilter { [PreserveSig] int In(int t, IntPtr c, int k, IntPtr i); [PreserveSig] int Rejected(IntPtr c, int k, int r); [PreserveSig] int Pending(IntPtr c, int k, int p); }
  class Waits : IOleMessageFilter { public int In(int t, IntPtr c, int k, IntPtr i) { return 0; } public int Rejected(IntPtr c, int k, int r) { return k < 60000 ? 200 : -1; } public int Pending(IntPtr c, int k, int p) { return 2; } }
  [DllImport("ole32.dll")] static extern int CoRegisterMessageFilter(IOleMessageFilter n, out IOleMessageFilter o);
  // a call Word refuses while it is busy is made again, for a minute
  public static void WaitWhileBusy() { IOleMessageFilter o; CoRegisterMessageFilter(new Waits(), out o); }
}
'@
$script:failed = 0; $script:shots = 0; $clock = [Diagnostics.Stopwatch]::StartNew()
function Say($what) { Write-Host ("{0,6:F1}  {1}" -f $clock.Elapsed.TotalSeconds, $what) }
function Check([bool]$ok, $what) { if (-not $ok) { $script:failed++ }; Say ($(if ($ok) { 'PASS  ' } else { 'FAIL  ' }) + $what) }
function Shot($name) {
  $b = [Windows.Forms.SystemInformation]::VirtualScreen; $p = New-Object Drawing.Bitmap $b.Width, $b.Height
  $g = [Drawing.Graphics]::FromImage($p); $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $g.Dispose()
  $script:shots++; $p.Save((Join-Path (Resolve-Path $Out) ('{0:00}-{1}.png' -f $script:shots, $name))); $p.Dispose()
}
function Get-Text { ([string]$doc.Content.Text).Trim() }
function Clear-Document { $doc.Content.Text = '' }
function Find-Ui($name) {
  $root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]$word.ActiveWindow.Hwnd)
  $root.FindFirst('Descendants', (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), $name))
}
function Click-Ui($name) {
  $e = Find-Ui $name; if (-not $e) { throw "no control '$name'" }
  $r = $e.Current.BoundingRectangle; [Live]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
}
function Click-Document { $l = 0; $t = 0; $w = 0; $h = 0
  $word.ActiveWindow.GetPoint([ref]$l, [ref]$t, [ref]$w, [ref]$h, $doc.Range(0, 0)); [Live]::Click($l + 3, $t + [int]($h / 2)) }
# a ribbon button really works: Bold, clicked with the mouse, changes the selection
function Test-Ribbon($when) {
  $before = $word.Selection.Font.Bold; Click-Ui 'Bold'; Start-Sleep -Milliseconds 700; $after = $word.Selection.Font.Bold
  Check ($before -ne $after) "ribbon works ${when}: Bold $before -> $after"; if ($before -ne $after) { Click-Ui 'Bold'; Start-Sleep -Milliseconds 400 }
}

# Word's first-run notice (privacy) lies over the window and refuses every call
function Close-Notice {
  $root = [Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $close = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), 'Close'
  foreach ($b in $root.FindAll('Descendants', $close)) { $r = $b.Current.BoundingRectangle; if ($r.Y -gt 100 -and $r.Width -gt 60) { [Live]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)); Start-Sleep 2; Say 'a notice closed'; return } }
}
# The add-in's command by its ribbon id. By script: PowerShell cannot call the object's methods itself.
function Run-Addin($id) { $said = & cscript //nologo $caller $id 2>&1 | Out-String; if ($said.Trim()) { throw "command ${id}: $($said.Trim())" } }
# Opens a pane, goes back to the document and types on while the pane loads: every letter must be in the document
function Test-Typing($when, $id, $seconds) {
  Clear-Document; Run-Addin $id; Click-Document; Start-Sleep -Milliseconds 300
  $sent = 0; $lost = $null; $watch = [Diagnostics.Stopwatch]::StartNew()
  while ($watch.Elapsed.TotalSeconds -lt $seconds) {
    [Live]::Type([string][char](97 + $sent % 26), 0); $sent++
    if (-not $lost -and -not [Live]::InDocument()) { $lost = '; after {0:F1} s the keyboard went to {1}' -f $watch.Elapsed.TotalSeconds, [Live]::Focus() }
    Start-Sleep -Milliseconds 150
  }
  Start-Sleep 1; $got = (Get-Text).Length; Shot ($when -replace '\W', '-'); Check ($got -eq $sent) "typing in the document, ${when}: $got of $sent letters$lost"
}
function Test-Answers($when) { $worst = [Live]::Stall($hwnd, 2000); Check ($worst -lt 1000 -and [Live]::IsWindowEnabled($hwnd)) "Word answers ${when}: longest wait $worst ms" }

$word = New-Object -ComObject Word.Application
$word.Visible = $true; $doc = $word.Documents.Add(); $word.Activate(); Start-Sleep 5
$hwnd = [IntPtr]$word.ActiveWindow.Hwnd; $null = [Live]::ShowWindow($hwnd, 3); $null = [Live]::SetForegroundWindow($hwnd)
$addin = $word.COMAddIns.Item('KleiKodesh'); Say "Word $($word.Version) $($word.Build); add-in connected: $($addin.Connect)"
Shot 'start'
$caller = Join-Path (Resolve-Path $Out) 'call.vbs'
Set-Content $caller ('Set o = GetObject(, "Word.Application").COMAddIns("KleiKodesh").Object' + "`r`n" + 'Execute "o." & WScript.Arguments(0)') -Encoding ASCII
try {
  [Live]::WaitWhileBusy(); Close-Notice; Click-Document
  if ($env:PROBE) { Invoke-Expression $env:PROBE }
  else {
    Test-Ribbon 'before any pane'
    Test-Typing 'Kitvei HaKodesh opened first' 'KitveiHakodesh' 25; Test-Ribbon 'with Kitvei HaKodesh open'
    Test-Typing 'Kiwix opened first' 'Kiwix' 15; Test-Ribbon 'with Kiwix open'
    foreach ($id in 'KitveiHakodesh', 'Kiwix', 'KitveiHakodesh') {
      Test-Typing "back to $id" $id 4
      Run-Addin 'TogglePaneFocus'; Start-Sleep 1; Check (-not [Live]::InDocument()) "the shortcut puts the keyboard in $id"
      Test-Answers "with the keyboard in $id"; Test-Ribbon "with the keyboard in $id"
    }
  }
} catch { $script:failed++; Say ('ERROR ' + ($_ | Out-String)) }
finally {
  try { Shot 'end' } catch { }
  $install = Split-Path ((Get-ItemProperty 'HKCU:\Software\Microsoft\Office\Word\Addins\KleiKodesh').Manifest -replace '^file:///', '' -replace '\|.*$', '')
  Get-ChildItem $install -Recurse -Filter *.log -ErrorAction SilentlyContinue | Where-Object Length -lt 5MB | ForEach-Object { Copy-Item $_.FullName (Join-Path $Out $_.Name) -Force }
  $doc.Saved = $true
  Get-Process WINWORD -ErrorAction SilentlyContinue | Stop-Process -Force
}
Say "$script:failed failed"
exit [int]($script:failed -gt 0)
