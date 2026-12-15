using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace KitveiHakodeshLib.AppWindow
{
    public static partial class ScreenDocking
    {
        // A window's rectangle includes invisible resize borders; what the eye sees is the
        // DWM frame. Halves are measured and set by what is visible, so the two windows
        // meet edge to edge with no gap.
        private static Rectangle VisibleBounds(Form form) => VisibleBounds(form.Handle);

        private static Rectangle VisibleBounds(IntPtr hwnd)
        {
            GetWindowRect(hwnd, out RECT outer);
            Rectangle bounds = Rectangle.FromLTRB(outer.Left, outer.Top, outer.Right, outer.Bottom);
            if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out RECT frame, Marshal.SizeOf(typeof(RECT))) != 0 || frame.Right <= frame.Left)
                return bounds;
            // The frame is in physical pixels; on a monitor with another scale than ours, this thread's
            // coordinates are not: the same share of the window, in ours.
            IntPtr before = EnterPhysicalPixels();
            GetWindowRect(hwnd, out RECT physical);
            LeavePhysicalPixels(before);
            int width = physical.Right - physical.Left, height = physical.Bottom - physical.Top;
            if (before == IntPtr.Zero || width <= 0 || height <= 0 || (width == bounds.Width && height == bounds.Height))
                return Rectangle.FromLTRB(frame.Left, frame.Top, frame.Right, frame.Bottom);
            double x = bounds.Width / (double)width, y = bounds.Height / (double)height;
            return Rectangle.FromLTRB(
                bounds.Left + (int)Math.Round((frame.Left - physical.Left) * x), bounds.Top + (int)Math.Round((frame.Top - physical.Top) * y),
                bounds.Left + (int)Math.Round((frame.Right - physical.Left) * x), bounds.Top + (int)Math.Round((frame.Bottom - physical.Top) * y));
        }

        // A rectangle of this thread's coordinates in physical pixels, by the monitor it is on.
        private static Rectangle ToPhysical(Rectangle r)
        {
            var rect = new RECT { Left = r.Left, Top = r.Top, Right = r.Right, Bottom = r.Bottom };
            IntPtr monitor = MonitorFromRect(ref rect, 2 /* nearest */);
            var ours = new MONITORINFO { size = Marshal.SizeOf(typeof(MONITORINFO)) };
            var real = ours;
            if (!GetMonitorInfo(monitor, ref ours)) return r;
            IntPtr before = EnterPhysicalPixels();
            bool known = GetMonitorInfo(monitor, ref real);
            LeavePhysicalPixels(before);
            if (before == IntPtr.Zero || !known || ours.work.Right <= ours.work.Left || ours.work.Bottom <= ours.work.Top) return r;
            double x = (real.work.Right - real.work.Left) / (double)(ours.work.Right - ours.work.Left);
            double y = (real.work.Bottom - real.work.Top) / (double)(ours.work.Bottom - ours.work.Top);
            return Rectangle.FromLTRB(
                real.work.Left + (int)Math.Round((r.Left - ours.work.Left) * x), real.work.Top + (int)Math.Round((r.Top - ours.work.Top) * y),
                real.work.Left + (int)Math.Round((r.Right - ours.work.Left) * x), real.work.Top + (int)Math.Round((r.Bottom - ours.work.Top) * y));
        }

        private static bool _noDpiContexts;

        // This thread's coordinates become physical pixels until LeavePhysicalPixels; zero where Windows
        // has no such switch (before Windows 10 1607).
        private static IntPtr EnterPhysicalPixels()
        {
            if (_noDpiContexts) return IntPtr.Zero;
            try { return SetThreadDpiAwarenessContext(new IntPtr(-3)); } // per monitor
            catch (EntryPointNotFoundException) { _noDpiContexts = true; return IntPtr.Zero; }
        }

        private static void LeavePhysicalPixels(IntPtr before)
        {
            if (before != IntPtr.Zero) SetThreadDpiAwarenessContext(before);
        }

        private static void SetVisibleBounds(Form form, Rectangle visible)
        {
            Rectangle outer = form.Bounds, seen = VisibleBounds(form);
            form.Bounds = Rectangle.FromLTRB(
                visible.Left - (seen.Left - outer.Left),
                visible.Top - (seen.Top - outer.Top),
                visible.Right + (outer.Right - seen.Right),
                visible.Bottom + (outer.Bottom - seen.Bottom));
        }

        // ── Win32 ─────────────────────────────────────────────────────────────────

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left, Top, Right, Bottom; }

        public const int WMSZ_LEFT = 1, WMSZ_RIGHT = 2, WMSZ_TOP = 3, WMSZ_TOPLEFT = 4, WMSZ_TOPRIGHT = 5, WMSZ_BOTTOM = 6, WMSZ_BOTTOMLEFT = 7, WMSZ_BOTTOMRIGHT = 8;
        private const uint GW_HWNDNEXT = 2;
        private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        // Topmost by this style, never Form.TopMost: WinForms gives such a form the focus when it is shown,
        // and Escape would no longer reach the window a tab is dragged from.
        private const int WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x08000000, WS_EX_TOPMOST = 0x8;

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);

        [DllImport("user32.dll")]
        private static extern IntPtr GetTopWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);

        [StructLayout(LayoutKind.Sequential)]
        private struct MONITORINFO { public int size; public RECT monitor, work; public int flags; }

        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromRect(ref RECT rect, uint flags);

        [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")]
        private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);

        [DllImport("user32.dll")]
        private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int key);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);

        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2;

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
    }
}
