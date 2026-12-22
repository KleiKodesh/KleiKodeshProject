using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    // Windows Snap is our tool, not our UI (users, 2026-12-22): after a snap the shell offers its own
    // chooser (Snap Assist) for any space left over, and the app's docking has already decided the
    // layout. Right after one of OUR snaps, that chooser is closed (Escape, as the reader would) and the
    // docked window gets the focus back. A chooser the reader opens by snapping a window themselves is
    // never touched: only the short watch after our own snap closes one.
    public static partial class ScreenDocking
    {
        // How long after our snap the chooser may still appear (it comes in the shell's own time).
        private const int SnapAssistWatchMs = 2000, SnapAssistTickMs = 100;

        private static Timer _snapAssistWatch;
        private static Form _snapAssistReturn;
        private static int _snapAssistTicks;

        private static void CloseSnapAssistAfterOurSnap(Form docked)
        {
            _snapAssistReturn = docked;
            _snapAssistTicks = 0;
            if (_snapAssistWatch == null)
            {
                _snapAssistWatch = new Timer { Interval = SnapAssistTickMs };
                _snapAssistWatch.Tick += (s, e) => WatchSnapAssist();
            }
            _snapAssistWatch.Start();
        }

        private static void WatchSnapAssist()
        {
            if (++_snapAssistTicks * SnapAssistTickMs > SnapAssistWatchMs) { _snapAssistWatch.Stop(); return; }
            if (!IsSnapAssist(GetForegroundWindow())) return;
            _snapAssistWatch.Stop();
            const byte VK_ESCAPE = 0x1B;
            const int KEYEVENTF_KEYUP = 2;
            keybd_event(VK_ESCAPE, 0, 0, IntPtr.Zero);
            keybd_event(VK_ESCAPE, 0, KEYEVENTF_KEYUP, IntPtr.Zero);
            Form back = _snapAssistReturn;
            _snapAssistReturn = null;
            if (back != null && !back.IsDisposed) back.BeginInvoke(new Action(() => { if (!back.IsDisposed) back.Activate(); }));
        }

        // The shell's chooser, and nothing else: Explorer's own window of the chooser's class - Windows 11
        // XamlExplorerHostIslandWindow, Windows 10 MultitaskingViewFrame. Start and Search are other
        // processes (StartMenuExperienceHost, SearchHost), so never matched.
        private static bool IsSnapAssist(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return false;
            var name = new StringBuilder(256);
            if (GetClassName(hwnd, name, name.Capacity) == 0) return false;
            string cls = name.ToString();
            if (cls != "XamlExplorerHostIslandWindow" && cls != "MultitaskingViewFrame") return false;
            GetWindowThreadProcessId(hwnd, out int pid);
            try { using (var p = System.Diagnostics.Process.GetProcessById(pid)) return string.Equals(p.ProcessName, "explorer", StringComparison.OrdinalIgnoreCase); }
            catch (ArgumentException) { return false; } // gone meanwhile
        }

        [DllImport("user32.dll")]
        private static extern int GetWindowThreadProcessId(IntPtr hwnd, out int processId);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);

        [DllImport("user32.dll")]
        private static extern void keybd_event(byte key, byte scan, int flags, IntPtr extra);
    }
}
