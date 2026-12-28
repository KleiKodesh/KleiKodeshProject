using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using WinSnap;
using WinSnapApi = WinSnap.Snap;

namespace KitveiHakodeshLib.AppWindow
{
    // Windows' own snap: a window put into its zone by the shell's snap engine, so Windows treats it as
    // snapped (IsWindowArranged, drag-away restores the pre-snap size, edge resize moves its snapped
    // neighbours). Windows owns the window from there; ScreenDocking only decides zones. The shell calls
    // live in the WinSnap library (github.com/KleiKodesh/WinSnap, submodule KitveiHakodesh/WinSnap).
    public static partial class ScreenDocking
    {
        private sealed class WindowsSnapPlacer : IWindowPlacer
        {
            /// <summary>
            /// The placer, or null where this Windows has no snap route (any zone, or halves). False when
            /// the shell did not answer now: worth asking again.
            /// </summary>
            public static bool TryCreate(out WindowsSnapPlacer placer)
            {
                placer = null;
                try
                {
                    int result = WinSnapApi.Init();
                    if (result == WinSnapApi.Ok) placer = new WindowsSnapPlacer();
                    else ReportWinSnapFailure("ScreenDocking.WindowsSnapPlacer", result);
                    return result == WinSnapApi.Ok || result == WinSnapApi.NoRoute;
                }
                catch (Exception ex)
                {
                    ReportSnapFailure("ScreenDocking.WindowsSnapPlacer", ex.GetType().Name, ex);
                    return true;
                }
            }

            public void Snap(Form window, Rectangle zone)
            {
                if (window == null || window.IsDisposed || !window.IsHandleCreated) return;
                ReleaseSnapProxiesOnThreadExit();
                // Windows 10 remembers the place the window has at this call; dragged here, that must be where
                // the drag began (as its own snap does, and Windows 11 here by itself).
                if (Environment.OSVersion.Version.Build < 22000 && window.WindowState == FormWindowState.Normal && !IsArranged(window.Handle))
                {
                    Rectangle began = Mimic.FreeBeforeDrag(window);
                    if (window.Bounds != began) window.Bounds = began;
                }
                HalfSnapped.Remove(window);
                // Every snap of ours is a place the app chose: never Windows' chooser after it (ScreenDocking.SnapAssist.cs).
                CloseSnapAssistAfterOurSnap(window);
                int result = TrySnapByWindows(window, zone);
                if (result == WinSnapApi.NoRoute && SnapThroughHalf(window, zone)) { Mimic.Forget(window); return; }
                // Windows took it. Pending: it finishes in its own time. OffZone: it is still on its way, or
                // Windows chose another size (the window's smallest, say) - its answer, never corrected here.
                if (result == WinSnapApi.Ok || result == WinSnapApi.Pending || result == WinSnapApi.OffZone) { Mimic.Forget(window); return; }
                // Windows said no (no route for this zone on this build, or a shell error).
                if (result != WinSnapApi.NoRoute) ReportWinSnapFailure("ScreenDocking.WindowsSnapPlacer.Snap", result);
                Rectangle free = Mimic.FreeBeforeDrag(window);
                if (IsArranged(window.Handle)) WinSnapApi.Unsnap(window.Handle);
                Mimic.Snap(window, zone, free);
            }

            private static int TrySnapByWindows(Form window, Rectangle zone)
            {
                try { return SnapByWindows(window.Handle, zone); }
                catch (Exception ex)
                {
                    ReportSnapFailure("ScreenDocking.WindowsSnapPlacer.Snap", ex.GetType().Name + "|" + ex.HResult.ToString("X8"), ex);
                    return WinSnapApi.Failed;
                }
            }

            // Windows 10's shell snaps only to the left or right half, but a snapped window given another
            // size stays snapped (measured, build 20348): snapped to the half first, then put on the zone.
            // Several may be on their way at once (the windows of the last run, at startup).
            private static readonly Dictionary<Form, (Rectangle Half, Rectangle Zone)> HalfSnapped = new Dictionary<Form, (Rectangle Half, Rectangle Zone)>();

            /// <summary>On a half, or still going there, before its zone.</summary>
            public static bool IsOnItsWay(Form window) => HalfSnapped.ContainsKey(window);

            public static void StopWaiting(Form window) => HalfSnapped.Remove(window);

            private static bool SnapThroughHalf(Form window, Rectangle zone)
            {
                Rectangle work = Screen.FromRectangle(zone).WorkingArea;
                bool left = zone.Left + zone.Width / 2 < work.Left + work.Width / 2;
                Rectangle half = HalfOf(work, left ? DropSide.Left : DropSide.Right);
                if (half == zone) return false;
                int result = TrySnapByWindows(window, half);
                if (result != WinSnapApi.Ok && result != WinSnapApi.Pending && result != WinSnapApi.OffZone)
                {
                    if (result != WinSnapApi.NoRoute) ReportWinSnapFailure("ScreenDocking.WindowsSnapPlacer.SnapThroughHalf", result);
                    return false;
                }
                HalfSnapped[window] = (half, zone);
                // There already, or the shell's own move comes later and the window goes on from there.
                OnPlaced(window);
                return true;
            }

            /// <summary>The window was placed by somebody (WM_WINDOWPOSCHANGED).</summary>
            public static void OnPlaced(Form window)
            {
                if (!HalfSnapped.TryGetValue(window, out var way)) return;
                Rectangle half = way.Half;
                if (IsIconic(window.Handle) || NativeMethods.IsZoomed(window.Handle)) { HalfSnapped.Remove(window); return; }
                // On the half: at least its size (a window has a smallest one), at its outer edge.
                Rectangle now = VisibleBounds(window);
                bool atEdge = Math.Abs(now.Left - half.Left) <= EdgeTolerance || Math.Abs(now.Right - half.Right) <= EdgeTolerance;
                if (!IsArranged(window.Handle) || !atEdge || Math.Abs(now.Top - half.Top) > EdgeTolerance
                    || now.Width < half.Width - EdgeTolerance || now.Height < half.Height - EdgeTolerance) return;
                HalfSnapped.Remove(window);
                SetVisibleBounds(window, way.Zone);
            }

            // The shell takes physical pixels; this thread's coordinates are not, on a monitor with another scale.
            private static int SnapByWindows(IntPtr hwnd, Rectangle zone)
            {
                Rectangle physical = ToPhysical(zone);
                var frame = new WsRect(physical.Left, physical.Top, physical.Right, physical.Bottom);
                if (physical == zone) return WinSnapApi.SnapToRect(hwnd, frame, WinSnapApi.KeepZOrder, 0);
                IntPtr before = EnterPhysicalPixels();
                try { return WinSnapApi.SnapToRect(hwnd, frame, WinSnapApi.KeepZOrder, 0); }
                finally { LeavePhysicalPixels(before); }
            }

            public bool IsSnapped(Form window) => Mimic.IsSnapped(window);
            public Rectangle FreeBounds(Form window) => Mimic.FreeBounds(window);

            // Windows does its own; these are for the windows it could not snap.
            public void OnSizing(Form window, int edge, ref RECT proposed) => Mimic.OnSizing(window, edge, ref proposed);
            public void OnSized(Form window) => Mimic.OnSized(window);
            public void OnMoving(Form window, ref RECT proposed)
            {
                HalfSnapped.Remove(window);
                Mimic.OnMoving(window, ref proposed);
            }
            public void Forget(Form window)
            {
                HalfSnapped.Remove(window);
                Mimic.Forget(window);
            }

            public string Describe(Form window)
                => Mimic.Describe(window);

            // Out of its zone where our code chose (a tab dropped in free space): moved, then Windows is told
            // it is a plain window there (no longer snapped), so its state matches where it is.
            public void PlaceFree(Form window, Rectangle bounds)
            {
                Mimic.PlaceFree(window, bounds);
                if (!window.IsHandleCreated) return;
                int result = WinSnapApi.Unsnap(window.Handle);
                if (result < 0) ReportWinSnapFailure("ScreenDocking.WindowsSnapPlacer.PlaceFree", result);
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WINDOWPLACEMENT
        {
            public int length, flags, showCmd;
            public Point minPosition, maxPosition;
            public RECT normalPosition;
        }

        [DllImport("user32.dll")]
        private static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);

        // Each kind of failure is reported once per process (windows snap often; one report says it all).
        private static readonly HashSet<string> ReportedSnapFailures = new HashSet<string>();

        private static void ReportSnapFailure(string where, string kind, Exception ex)
        {
            if (ReportedSnapFailures.Add(where + "|" + kind)) ChromeTabsHandledErrors.Report(where, ex);
        }

        // A WinSnap result other than snapped: its text is "step: 0xHRESULT: detail"; step + HRESULT name the kind.
        private static void ReportWinSnapFailure(string where, int result)
        {
            int hr = WinSnapApi.LastError(out string message);
            int second = message.IndexOf(':', message.IndexOf(':') + 1);
            string kind = "result " + result + "|" + (second > 0 ? message.Substring(0, second) : message);
            Exception ex = result == WinSnapApi.NoRoute
                ? (Exception)new NotSupportedException("No Windows snap on Windows " + Environment.OSVersion.Version + "; placing windows directly. " + message)
                : new COMException("WinSnap result " + result + ": " + message, hr);
            ReportSnapFailure(where, kind, ex);
        }

        // WinSnap keeps the shell's proxies per UI thread: released when that thread's message loop ends.
        [ThreadStatic] private static bool _snapThreadExitHooked;

        private static void ReleaseSnapProxiesOnThreadExit()
        {
            if (_snapThreadExitHooked) return;
            _snapThreadExitHooked = true;
            int thread = System.Threading.Thread.CurrentThread.ManagedThreadId;
            EventHandler onExit = null;
            // ThreadExit is one event for every UI thread: act only for this one.
            onExit = (s, e) =>
            {
                if (System.Threading.Thread.CurrentThread.ManagedThreadId != thread) return;
                Application.ThreadExit -= onExit;
                WinSnapApi.Shutdown();
            };
            Application.ThreadExit += onExit;
        }

        // Windows 7 and 8, early Windows 10: no IsWindowArranged.
        private static bool _noIsWindowArranged;

        /// <summary>Windows resizes the neighbours of this window itself when its shared edge is dragged.</summary>
        private static bool WindowsResizesNeighbours(IntPtr hwnd) => IsArranged(hwnd) && !_noIsWindowArranged;

        /// <summary>Snapped by Windows (our drop, Win+arrow, the Snap Layouts flyout, a drag to the screen's edge).</summary>
        private static bool IsArranged(IntPtr hwnd)
        {
            if (!_noIsWindowArranged)
                try { return IsWindowArranged(hwnd); }
                catch (EntryPointNotFoundException) { _noIsWindowArranged = true; }
            // Windows keeps a snapped window's place from before as its normal one, so it is not where the window is.
            if (!GetWindowRect(hwnd, out RECT now) || !TryGetNormalBounds(hwnd, out Rectangle normal)) return false;
            return normal != Rectangle.FromLTRB(now.Left, now.Top, now.Right, now.Bottom);
        }

        /// <summary>The place Windows gives back to a window shown normally (screen coordinates); false when minimized or maximized.</summary>
        private static bool TryGetNormalBounds(IntPtr hwnd, out Rectangle normal)
        {
            const int SW_SHOWNORMAL = 1;
            normal = Rectangle.Empty;
            var placement = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
            if (!GetWindowPlacement(hwnd, ref placement) || placement.showCmd != SW_SHOWNORMAL) return false;
            RECT r = placement.normalPosition;
            normal = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
            normal.Offset(PlacementOrigin(hwnd));
            return true;
        }

        /// <summary>The normal place of a minimized window (screen coordinates); false when it comes back maximized.</summary>
        private const int WPF_RESTORETOMAXIMIZED = 2;

        private static bool TryGetPlaceBehindMinimized(IntPtr hwnd, out Rectangle normal)
        {
            normal = Rectangle.Empty;
            var placement = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
            if (!GetWindowPlacement(hwnd, ref placement) || (placement.flags & WPF_RESTORETOMAXIMIZED) != 0) return false;
            RECT r = placement.normalPosition;
            normal = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
            normal.Offset(PlacementOrigin(hwnd));
            return true;
        }

        // A WINDOWPLACEMENT is counted from the work area's corner, except for tool windows.
        private static Point PlacementOrigin(IntPtr hwnd)
        {
            if ((NativeMethods.GetWindowLongInt(hwnd, NativeMethods.GWL_EXSTYLE_INDEX) & WS_EX_TOOLWINDOW) != 0) return Point.Empty;
            Screen screen = Screen.FromHandle(hwnd);
            return new Point(screen.WorkingArea.Left - screen.Bounds.Left, screen.WorkingArea.Top - screen.Bounds.Top);
        }

        [DllImport("user32.dll")]
        private static extern bool IsWindowArranged(IntPtr hwnd);
    }
}
