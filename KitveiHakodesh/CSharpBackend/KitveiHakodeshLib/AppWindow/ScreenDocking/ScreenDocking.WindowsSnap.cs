using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using WinSnap;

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
            // Asked of the shell, its move or arranged mark not landed yet: confirmed by the window's WM_WINDOWPOSCHANGED.
            private readonly Dictionary<Form, Rectangle> _pending = new Dictionary<Form, Rectangle>();

            /// <summary>A placer when WinSnap has a snap route on this Windows (any zone, or halves); else null.</summary>
            public static WindowsSnapPlacer TryCreate()
            {
                try
                {
                    uint caps = Snap.Capabilities(out _);
                    if ((caps & (Snap.CapAnyZone | Snap.CapHalves)) != 0) return new WindowsSnapPlacer();
                    ReportWinSnapFailure("ScreenDocking.WindowsSnapPlacer", Snap.NoRoute);
                }
                catch (Exception ex) { ReportSnapFailure("ScreenDocking.WindowsSnapPlacer", ex.GetType().Name, ex); }
                return null;
            }

            public void Place(Form window, Rectangle zone)
            {
                if (window == null || window.IsDisposed || !window.IsHandleCreated) return;
                ReleaseSnapProxiesOnThreadExit();
                int result;
                try { result = Snap.SnapToRect(window.Handle, new WsRect(zone.Left, zone.Top, zone.Right, zone.Bottom), Snap.KeepZOrder, 0); }
                catch (Exception ex)
                {
                    ReportSnapFailure("ScreenDocking.WindowsSnapPlacer.Place", ex.GetType().Name + "|" + ex.HResult.ToString("X8"), ex);
                    result = Snap.Failed;
                }
                _pending.Remove(window);
                if (result == Snap.Ok) return;
                if (result == Snap.Pending) { _pending[window] = zone; return; }
                // Windows said no (no route for this zone on this build, or a shell error): placed directly.
                if (result != Snap.NoRoute) ReportWinSnapFailure("ScreenDocking.WindowsSnapPlacer.Place", result);
                SetVisibleBounds(window, zone);
            }

            // Out of its zone where our code chose (a tab dropped in free space): moved, then Windows is told
            // it is a plain window there (no longer snapped), so its state matches where it is.
            public void PlaceFree(Form window, Rectangle bounds)
            {
                _pending.Remove(window);
                window.Bounds = bounds;
                if (!window.IsHandleCreated) return;
                int result = Snap.Unsnap(window.Handle);
                if (result < 0) ReportWinSnapFailure("ScreenDocking.WindowsSnapPlacer.PlaceFree", result);
            }

            // Windows' own answer to a pending snap: arranged in the zone = done; arranged elsewhere = it failed.
            public void OnWindowPosChanged(Form window)
            {
                if (!_pending.TryGetValue(window, out Rectangle zone)) return;
                if (window.IsDisposed || !window.IsHandleCreated || !IsArranged(window.Handle)) return;
                _pending.Remove(window);
                if (VisibleBounds(window) == zone) return;
                ReportSnapFailure("ScreenDocking.WindowsSnapPlacer.OnWindowPosChanged", "off zone", new InvalidOperationException(
                    "Windows snapped the window off its zone: zone " + zone + ", frame " + VisibleBounds(window)));
                SetVisibleBounds(window, zone);
            }

            public void Forget(Form window) => _pending.Remove(window);

            // Snapped by Windows: its edge resize and drag-away are Windows'. Placed directly (no route for that zone): ours.
            public bool WindowsOwnsResize(Form window)
                => window != null && !window.IsDisposed && window.IsHandleCreated && IsArranged(window.Handle);

            public string Describe(Form window)
                => window == null || !window.IsHandleCreated ? "none"
                    : (IsArranged(window.Handle) ? "snapped" : "not-arranged") + (_pending.ContainsKey(window) ? " pending" : "");
        }

        // Each kind of failure is reported once per process (a layout runs often; one report says it all).
        private static readonly HashSet<string> ReportedSnapFailures = new HashSet<string>();

        private static void ReportSnapFailure(string where, string kind, Exception ex)
        {
            if (ReportedSnapFailures.Add(where + "|" + kind)) ChromeTabsHandledErrors.Report(where, ex);
        }

        // A WinSnap result other than snapped: its text is "step: 0xHRESULT: detail"; step + HRESULT name the kind.
        private static void ReportWinSnapFailure(string where, int result)
        {
            int hr = Snap.LastError(out string message);
            int second = message.IndexOf(':', message.IndexOf(':') + 1);
            string kind = "result " + result + "|" + (second > 0 ? message.Substring(0, second) : message);
            Exception ex = result == Snap.NoRoute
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
                Snap.Shutdown();
            };
            Application.ThreadExit += onExit;
        }

        // Straight to user32 (no WinSnap error record), false where Windows lacks it.
        private static bool _noIsWindowArranged;

        private static bool IsArranged(IntPtr hwnd)
        {
            if (_noIsWindowArranged) return false;
            try { return IsWindowArranged(hwnd); }
            catch (EntryPointNotFoundException) { _noIsWindowArranged = true; return false; }
        }

        [DllImport("user32.dll")]
        private static extern bool IsWindowArranged(IntPtr hwnd);
    }
}
