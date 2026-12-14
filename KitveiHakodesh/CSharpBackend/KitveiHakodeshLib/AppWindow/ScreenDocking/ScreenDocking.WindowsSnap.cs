using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    // Windows 11's own snap: a window put into its zone through the shell's snap component, so
    // Windows treats it as snapped (IsWindowArranged, drag-away restores the pre-snap size, Snap
    // Groups). Where the call is missing or fails, the caller places the window itself.
    public static partial class ScreenDocking
    {
        private static readonly Guid ClsidImmersiveShell = new Guid("c2f03a33-21f5-47fa-b4bb-156362a2f239");
        private static readonly Guid SidSnapComponent = new Guid("4128efbd-072b-4d9c-ad0f-37a7e12dd9ab");
        private static readonly Guid IidServiceProvider = new Guid("6d5140c1-7436-11ce-8034-00aa006009fa");

        // ISnapComponent2 per Windows build, newest first; the first QueryService accepts is used.
        private static readonly Guid[] SnapComponentIids =
        {
            new Guid("1da3501e-cf8d-5263-a3c5-7f0e104a514a"), // 26100.4202+, 26200, 26300, 28000
            new Guid("013c1002-0e08-58b5-ae98-dcf94a99e472"), // 26100.1
            new Guid("5e9e5234-68b0-59eb-92a9-b3676447192b"), // 22621.6060+, 22631
            new Guid("552e606d-c9c1-5889-8c4d-51de874f6eff"), // 22621.4317
            new Guid("35599429-ed7e-5383-bdbe-66e4ac7af3f4"), // early 22621
        };

        private const int SnapWindowWithZOrderSlot = 7, SnapOptions = 2;

        // Resolved once per process: which IID works, or that none does. Never results.
        private static Guid? _snapIid;
        private static bool _snapUnavailable;

        [StructLayout(LayoutKind.Sequential)]
        private struct WinRtRect { public float X, Y, Width, Height; }

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int QueryServiceFn(IntPtr self, ref Guid sid, ref Guid iid, out IntPtr result);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int SnapWindowWithZOrderFn(IntPtr self, ulong hwnd, ulong insertAfter, WinRtRect rect, int options);

        // The snap component, kept for the process (a COM handle, like any open interface; never results).
        private static IntPtr _snapComponent;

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
            if (_snapUnavailable || window == null || window.IsDisposed || !window.IsHandleCreated) return false;
            IntPtr hwnd = window.Handle;
            try
            {
                if (IsIconic(hwnd)) ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                // Already put there by the shell and still there: nothing to ask it for.
                ConfirmPendingSnap(window);
                if (ShellZones.TryGetValue(window, out Rectangle known) && known == visible
                    && VisibleBounds(window) == visible && IsArranged(hwnd)) return true;
                ShellZones.Remove(window);
                // Asked before, and Windows never marked it snapped: say so (once), and ask again.
                if (PendingSnaps.TryGetValue(window, out Rectangle waited) && waited == visible)
                    ReportSnapFailure("ScreenDocking.TrySnapToZone", new InvalidOperationException(
                        "Windows snap never marked the window arranged: zone " + visible));
                PendingSnaps.Remove(window);

                // The shell's own move can land after the call returns (measured: some calls returned
                // with the frame still in its old place). Placed by us first, the window is in its zone
                // at once whatever the shell's timing; the shell then only records it as snapped.
                if (VisibleBounds(window) != visible) SetVisibleBounds(window, visible);

                var rect = new WinRtRect { X = visible.X, Y = visible.Y, Width = visible.Width, Height = visible.Height };
                // Keep its place in the window order: insert after the window now above it (none = top).
                IntPtr above = GetWindow(hwnd, GW_HWNDPREV);
                if (!CallSnap(hwnd, above, rect, out int hr)) return false;
                if (hr == RPC_E_DISCONNECTED || hr == RPC_S_SERVER_UNAVAILABLE)
                {
                    // Explorer restarted: the kept component is dead. Get a new one, once.
                    DropSnapComponent();
                    if (!CallSnap(hwnd, above, rect, out hr)) return false;
                }
                if (hr < 0)
                {
                    ReportSnapFailure("ScreenDocking.TrySnapToZone",
                        new COMException("SnapWindowWithZOrder failed for zone " + visible, hr));
                    return false;
                }

                Rectangle got = VisibleBounds(window);
                if (got != visible)
                {
                    ReportSnapFailure("ScreenDocking.TrySnapToZone", new InvalidOperationException(
                        "Windows snap moved the window off its zone: zone " + visible + ", frame " + got));
                    return false;
                }
                if (IsArranged(hwnd)) ShellZones[window] = visible;
                // Not marked snapped yet (the shell does it after the call at times): confirmed by
                // the window's next WM_WINDOWPOSCHANGED or its next placement.
                else PendingSnaps[window] = visible;
                return true;
            }
            catch (Exception ex)
            {
                ReportSnapFailure("ScreenDocking.TrySnapToZone", ex);
                return false;
            }
        }

        private const int RPC_E_DISCONNECTED = unchecked((int)0x80010108), RPC_S_SERVER_UNAVAILABLE = unchecked((int)0x800706BA);

        // False: no snap component to call (CreateSnapComponent reported why).
        private static bool CallSnap(IntPtr hwnd, IntPtr above, WinRtRect rect, out int hr)
        {
            hr = 0;
            if (_snapComponent == IntPtr.Zero) _snapComponent = CreateSnapComponent();
            if (_snapComponent == IntPtr.Zero) return false;
            var fn = Marshal.GetDelegateForFunctionPointer<SnapWindowWithZOrderFn>(VtableSlot(_snapComponent, SnapWindowWithZOrderSlot));
            hr = fn(_snapComponent, (ulong)hwnd.ToInt64(), (ulong)above.ToInt64(), rect, SnapOptions);
            return true;
        }

        private static void DropSnapComponent()
        {
            IntPtr old = _snapComponent;
            _snapComponent = IntPtr.Zero;
            if (old != IntPtr.Zero)
                try { Marshal.Release(old); }
                catch (Exception ex) { ReportSnapFailure("ScreenDocking.DropSnapComponent", ex); }
        }

        // A new ISnapComponent2 (the caller owns the reference), or zero. The working IID is found once.
        private static IntPtr CreateSnapComponent()
        {
            Guid clsid = ClsidImmersiveShell, iidSp = IidServiceProvider;
            int hr = CoCreateInstance(ref clsid, IntPtr.Zero, CLSCTX_LOCAL_SERVER, ref iidSp, out IntPtr provider);
            if (hr < 0 || provider == IntPtr.Zero)
            {
                // The shell may be restarting: report, but do not give up for the process.
                ReportSnapFailure("ScreenDocking.CreateSnapComponent",
                    new COMException("CoCreateInstance(ImmersiveShell) failed", hr));
                return IntPtr.Zero;
            }
            try
            {
                var queryService = Marshal.GetDelegateForFunctionPointer<QueryServiceFn>(VtableSlot(provider, 3));
                Guid sid = SidSnapComponent;
                if (_snapIid.HasValue)
                {
                    Guid iid = _snapIid.Value;
                    hr = queryService(provider, ref sid, ref iid, out IntPtr snap);
                    if (hr >= 0 && snap != IntPtr.Zero) return snap;
                    ReportSnapFailure("ScreenDocking.CreateSnapComponent",
                        new COMException("QueryService(" + iid + ") failed after it had worked", hr));
                    return IntPtr.Zero;
                }
                string tried = "";
                foreach (Guid candidate in SnapComponentIids)
                {
                    Guid iid = candidate;
                    hr = queryService(provider, ref sid, ref iid, out IntPtr snap);
                    if (hr >= 0 && snap != IntPtr.Zero) { _snapIid = candidate; return snap; }
                    tried += " " + candidate + "=0x" + hr.ToString("X8");
                }
                _snapUnavailable = true;
                ReportSnapFailure("ScreenDocking.CreateSnapComponent", new NotSupportedException(
                    "No known ISnapComponent2 on Windows " + Environment.OSVersion.Version + "; placing windows directly. Tried:" + tried));
                return IntPtr.Zero;
            }
            finally { Marshal.Release(provider); }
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
            IntPtr hwnd = window.Handle;
            if (IsIconic(hwnd) || !IsArranged(hwnd)) return;
            try
            {
                // SetWindowPlacement in the normal state, its normal rectangle the one it has now: Windows
                // forgets the snap and the window does not move (measured: ShowWindow(SW_RESTORE) also
                // un-snaps, but jumps the window back to its size from before the snap).
                Rectangle keep = window.Bounds;
                var wp = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
                if (!GetWindowPlacement(hwnd, ref wp)) return;
                // The normal rectangle is in workspace coordinates (relative to the working area),
                // except for a tool window, whose is in screen coordinates.
                Screen screen = Screen.FromHandle(hwnd);
                bool toolWindow = (GetWindowLong(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0;
                int dx = toolWindow ? 0 : screen.WorkingArea.Left - screen.Bounds.Left;
                int dy = toolWindow ? 0 : screen.WorkingArea.Top - screen.Bounds.Top;
                wp.showCmd = SW_SHOWNOACTIVATE;
                wp.flags = 0;
                wp.rcNormalPosition = new RECT { Left = keep.Left - dx, Top = keep.Top - dy, Right = keep.Right - dx, Bottom = keep.Bottom - dy };
                SetWindowPlacement(hwnd, ref wp);
            }
            catch (Exception ex) { ReportSnapFailure("ScreenDocking.ClearWindowsSnap", ex); }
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

        [StructLayout(LayoutKind.Sequential)]
        private struct WINDOWPLACEMENT { public int length, flags, showCmd; public Point ptMinPosition, ptMaxPosition; public RECT rcNormalPosition; }

        private const int GWL_EXSTYLE = -20;

        [DllImport("user32.dll")]
        private static extern int GetWindowLong(IntPtr hwnd, int index);

        [DllImport("user32.dll")]
        private static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);

        // Each kind of failure is reported once per process (a layout runs often; one report says it all).
        private static readonly System.Collections.Generic.HashSet<string> ReportedSnapFailures = new System.Collections.Generic.HashSet<string>();

        private static void ReportSnapFailure(string where, Exception ex)
        {
            string kind = where + "|" + ex.GetType().Name + "|" + (ex is COMException c ? c.ErrorCode.ToString("X8") : ex.Message.Split(':')[0]);
            if (ReportedSnapFailures.Add(kind)) ChromeTabsHandledErrors.Report(where, ex);
        }

        private const uint GW_HWNDPREV = 3;

        private static IntPtr VtableSlot(IntPtr comObject, int slot) =>
            Marshal.ReadIntPtr(Marshal.ReadIntPtr(comObject), slot * IntPtr.Size);

        private static bool _noIsWindowArranged;

        private static bool IsArranged(IntPtr hwnd)
        {
            if (_noIsWindowArranged) return false;
            try { return IsWindowArranged(hwnd); }
            catch (EntryPointNotFoundException) { _noIsWindowArranged = true; return false; }
        }

        private const uint CLSCTX_LOCAL_SERVER = 0x4;
        private const int SW_SHOWNOACTIVATE = 4;

        [DllImport("ole32.dll")]
        private static extern int CoCreateInstance(ref Guid clsid, IntPtr outer, uint context, ref Guid iid, out IntPtr result);

        [DllImport("user32.dll")]
        private static extern bool IsWindowArranged(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hwnd, int cmd);
    }
}
