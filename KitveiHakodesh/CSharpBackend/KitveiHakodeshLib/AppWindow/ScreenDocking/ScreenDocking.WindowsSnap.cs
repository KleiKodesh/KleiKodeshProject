using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using WinSnap;

namespace KitveiHakodeshLib.AppWindow
{
    // Windows' own snap: a window put into its zone through the shell's snap engine, so Windows
    // treats it as snapped (IsWindowArranged, drag-away restores the pre-snap size, Snap Groups).
    // The shell calls live in the WinSnap library (github.com/KleiKodesh/WinSnap, submodule
    // KitveiHakodesh/WinSnap, referenced as a project). Where it has no route or fails, the caller
    // places the window itself.
    public static partial class ScreenDocking
    {
        // Where the shell itself last snapped each window. A window moved by our code since (a line
        // drag sets bounds directly) keeps Windows' arranged flag, so frame + flag alone do not
        // prove the shell knows its zone: only this does.
        private static readonly System.Collections.Generic.Dictionary<Form, Rectangle> ShellZones = new System.Collections.Generic.Dictionary<Form, Rectangle>();

        // Asked of the shell, in place, but not yet reported arranged by Windows.
        private static readonly System.Collections.Generic.Dictionary<Form, Rectangle> PendingSnaps = new System.Collections.Generic.Dictionary<Form, Rectangle>();

        /// <summary>A window waiting for Windows to mark it snapped: recorded once Windows has (WM_WINDOWPOSCHANGED).</summary>
        private static void ConfirmPendingSnap(Form window)
        {
            if (!PendingSnaps.TryGetValue(window, out Rectangle zone)) return;
            if (window.IsDisposed || !window.IsHandleCreated || VisibleBounds(window) != zone) { PendingSnaps.Remove(window); return; }
            if (!IsArranged(window.Handle)) return;
            PendingSnaps.Remove(window);
            ShellZones[window] = zone;
        }

        /// <summary>
        /// Puts the window's visible frame on <paramref name="visible"/> (physical pixels) by Windows
        /// snap. True when it is exactly there and the shell took the call (Windows marks it arranged
        /// at once or by its next WM_WINDOWPOSCHANGED); false = place it yourself.
        /// </summary>
        private static bool TrySnapToZone(Form window, Rectangle visible)
        {
            if (window == null || window.IsDisposed || !window.IsHandleCreated) return false;
            IntPtr hwnd = window.Handle;
            ReleaseSnapProxiesOnThreadExit();
            try
            {
                // Already put there by the shell and still there: nothing to ask it for.
                ConfirmPendingSnap(window);
                if (ShellZones.TryGetValue(window, out Rectangle known) && known == visible
                    && VisibleBounds(window) == visible && IsArranged(hwnd)) return true;
                ShellZones.Remove(window);
                // Asked before, and Windows never marked it snapped: say so (once), and ask again.
                if (PendingSnaps.TryGetValue(window, out Rectangle waited) && waited == visible)
                    ReportSnapFailure("ScreenDocking.TrySnapToZone", "never arranged", new InvalidOperationException(
                        "Windows snap never marked the window arranged: zone " + visible));
                PendingSnaps.Remove(window);

                // The shell's own move can land after the call returns (measured: some calls returned
                // with the frame still in its old place). Placed by us first, the window is in its zone
                // at once whatever the shell's timing; the shell then only records it as snapped.
                if (IsIconic(hwnd)) ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                if (VisibleBounds(window) != visible) SetVisibleBounds(window, visible);

                var frame = new WsRect(visible.Left, visible.Top, visible.Right, visible.Bottom);
                // Keep its place in the window order (after the window now above it).
                int result = Snap.SnapToRect(hwnd, frame, Snap.KeepZOrder, 0);
                switch (result)
                {
                    case Snap.Ok: ShellZones[window] = visible; return true;
                    // Not marked snapped yet (the shell does it after the call at times): confirmed by
                    // the window's next WM_WINDOWPOSCHANGED or its next placement.
                    case Snap.Pending: PendingSnaps[window] = visible; return true;
                    default: ReportWinSnapFailure("ScreenDocking.TrySnapToZone", result); return false;
                }
            }
            catch (Exception ex)
            {
                ReportSnapFailure("ScreenDocking.TrySnapToZone", ex.GetType().Name + "|" + ex.HResult.ToString("X8"), ex);
                return false;
            }
        }

        /// <summary>
        /// A window our code takes out of its place: Windows forgets it was snapped (no longer
        /// arranged), and it stays exactly where it is. A drag by the reader has done this already.
        /// </summary>
        private static void ClearWindowsSnap(Form window)
        {
            if (window == null) return;
            ForgetShellSnap(window);
            if (window == _closingWindow || window.IsDisposed || !window.IsHandleCreated) return;
            try
            {
                // WinSnap: SetWindowPlacement in the normal state with the bounds it has now (no jump;
                // ShowWindow(SW_RESTORE) would also un-snap, but jumps back to the size from before the snap).
                int result = Snap.Unsnap(window.Handle);
                if (result < 0) ReportWinSnapFailure("ScreenDocking.ClearWindowsSnap", result);
            }
            catch (Exception ex) { ReportSnapFailure("ScreenDocking.ClearWindowsSnap", ex.GetType().Name + "|" + ex.HResult.ToString("X8"), ex); }
        }

        // What we know of the shell's snap of a window, dropped (the window leaves, or closes).
        private static void ForgetShellSnap(Form window)
        {
            ShellZones.Remove(window);
            PendingSnaps.Remove(window);
        }

        // A window closing now (no unsnap call for it), and one undocked by the reader's drag (unsnapped when the drag ends if still snapped).
        private static Form _closingWindow, _unsnapAfterDrag;
        // Where the drag that undocked _unsnapAfterDrag last put it (its WM_MOVING rectangle).
        private static Rectangle _unsnapAfterDragRect;

        private static void NoteDragRect(Form window, RECT moving)
        {
            if (_unsnapAfterDrag == window) _unsnapAfterDragRect = Rectangle.FromLTRB(moving.Left, moving.Top, moving.Right, moving.Bottom);
        }

        // Each kind of failure is reported once per process (a layout runs often; one report says it all).
        private static readonly System.Collections.Generic.HashSet<string> ReportedSnapFailures = new System.Collections.Generic.HashSet<string>();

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
                ? (Exception)new NotSupportedException("No Windows snap for this zone on Windows " + Environment.OSVersion.Version + "; placing windows directly. " + message)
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

        // Asked on every placement: straight to user32 (no WinSnap error record), false where Windows lacks it.
        private static bool _noIsWindowArranged;

        private static bool IsArranged(IntPtr hwnd)
        {
            if (_noIsWindowArranged) return false;
            try { return IsWindowArranged(hwnd); }
            catch (EntryPointNotFoundException) { _noIsWindowArranged = true; return false; }
        }

        private const int SW_SHOWNOACTIVATE = 4;

        [DllImport("user32.dll")]
        private static extern bool IsWindowArranged(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hwnd, int cmd);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hwnd);
    }
}
