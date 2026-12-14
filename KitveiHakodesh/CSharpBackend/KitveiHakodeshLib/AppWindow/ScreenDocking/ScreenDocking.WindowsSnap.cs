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

        /// <summary>
        /// Puts the window's visible frame on <paramref name="visible"/> (physical pixels) by Windows
        /// snap. True only when Windows reports it arranged exactly there; false = place it yourself.
        /// </summary>
        private static bool TrySnapToZone(Form window, Rectangle visible)
        {
            if (_snapUnavailable || window == null || window.IsDisposed || !window.IsHandleCreated) return false;
            IntPtr hwnd = window.Handle;
            try
            {
                // Already there and arranged: nothing to ask the shell for.
                if (!IsIconic(hwnd) && VisibleBounds(window) == visible && IsArranged(hwnd)) return true;

                IntPtr snap = CreateSnapComponent();
                if (snap == IntPtr.Zero) return false;
                try
                {
                    if (IsIconic(hwnd)) ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    var fn = Marshal.GetDelegateForFunctionPointer<SnapWindowWithZOrderFn>(VtableSlot(snap, SnapWindowWithZOrderSlot));
                    var rect = new WinRtRect { X = visible.X, Y = visible.Y, Width = visible.Width, Height = visible.Height };
                    // Keep its place in the window order: insert after the window now above it (none = top).
                    IntPtr above = GetWindow(hwnd, GW_HWNDPREV);
                    int hr = fn(snap, (ulong)hwnd.ToInt64(), (ulong)above.ToInt64(), rect, SnapOptions);
                    if (hr < 0)
                    {
                        ReportSnapFailure("ScreenDocking.TrySnapToZone",
                            new COMException("SnapWindowWithZOrder failed for zone " + visible, hr));
                        return false;
                    }
                }
                finally { Marshal.Release(snap); }

                Rectangle got = VisibleBounds(window);
                bool arranged = IsArranged(hwnd), iconic = IsIconic(hwnd);
                if (got == visible && arranged && !iconic) return true;
                ReportSnapFailure("ScreenDocking.TrySnapToZone", new InvalidOperationException(
                    "Windows snap did not land: zone " + visible + ", frame " + got + ", arranged " + arranged + ", iconic " + iconic));
                return false;
            }
            catch (Exception ex)
            {
                ReportSnapFailure("ScreenDocking.TrySnapToZone", ex);
                return false;
            }
        }

        // A fresh ISnapComponent2 (caller releases), or zero. The working IID is found once.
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
