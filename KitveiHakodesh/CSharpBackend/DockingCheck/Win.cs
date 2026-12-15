using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace DockingCheck
{
    /// <summary>What Windows says about windows, and a real mouse and keyboard (SendInput).</summary>
    internal static class Win
    {
        public const int HTCLIENT = 1, HTCAPTION = 2, HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTBOTTOM = 15;
        public const int SC_MINIMIZE = 0xF020, SC_MAXIMIZE = 0xF030, SC_RESTORE = 0xF120;
        public const ushort VK_SHIFT = 0x10, VK_ESCAPE = 0x1B;

        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; public Rectangle ToRectangle() => Rectangle.FromLTRB(L, T, R, B); }

        [StructLayout(LayoutKind.Sequential)] private struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
        [StructLayout(LayoutKind.Sequential)] private struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
        [StructLayout(LayoutKind.Explicit)] private struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
        [StructLayout(LayoutKind.Sequential)] private struct INPUT { public uint type; public INPUTUNION u; }

        [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, INPUT[] inputs, int size);
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point p);
        [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point p);
        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr h, int msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
        [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowArranged(IntPtr h);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr GetTopWindow(IntPtr h);
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder s, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SystemParametersInfo(uint action, uint param, ref int value, uint flags);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SystemParametersInfo(uint action, uint param, IntPtr value, uint flags);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT r, int size);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
        [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr h);
        [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr h, IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int rop);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct DEVMODE
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string device;
            public short specVersion, driverVersion, size, driverExtra;
            public int fields, positionX, positionY, orientation, fixedOutput;
            public short color, duplex, yResolution, ttOption, collate;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string form;
            public short logPixels;
            public int bitsPerPel, width, height, flags, frequency, icmMethod, icmIntent, mediaType, ditherType, reserved1, reserved2, panningWidth, panningHeight;
        }
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int ChangeDisplaySettings(ref DEVMODE dm, int flags);

        // ── Windows ──────────────────────────────────────────────────────────────

        /// <summary>Windows can be asked to snap a window (10 and up); before that the app's own fallback does it.</summary>
        public static bool SnapsByRequest => Environment.OSVersion.Version.Major >= 10;

        public static Rectangle Frame(IntPtr h)
        {
            // Windows 7 and 8 count a title bar they draw themselves into a maximized window's frame.
            bool plain = !SnapsByRequest && IsZoomed(h);
            if (!plain && DwmGetWindowAttribute(h, 9, out RECT r, 16) == 0) return r.ToRectangle();
            GetWindowRect(h, out r);
            return r.ToRectangle();
        }

        [StructLayout(LayoutKind.Sequential)] private struct WINDOWPLACEMENT { public int length, flags, showCmd; public Point min, max; public RECT normal; }
        [DllImport("user32.dll")] private static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT placement);

        /// <summary>Snapped, where Windows cannot be asked: it stands elsewhere than its remembered normal place. (The taskbar is at the bottom: work area and screen start at the same corner.)</summary>
        public static bool HasOtherNormalPlace(IntPtr h)
        {
            var p = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
            return GetWindowPlacement(h, ref p) && p.showCmd == 1 && GetWindowRect(h, out RECT r) && r.ToRectangle() != p.normal.ToRectangle();
        }

        public static string ClassOf(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
        public static string TitleOf(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, 256); return s.ToString(); }
        public static int ProcessOf(IntPtr h) { GetWindowThreadProcessId(h, out uint pid); return (int)pid; }
        public static bool IsCloaked(IntPtr h) => DwmGetWindowAttribute(h, 14, out int cloaked, 4) == 0 && cloaked != 0;

        public static string Describe(IntPtr h)
        {
            string program;
            try { using (var p = System.Diagnostics.Process.GetProcessById(ProcessOf(h))) program = p.ProcessName; }
            catch (Exception) { program = "?"; }
            return ClassOf(h) + " \"" + TitleOf(h) + "\" of " + program + " " + Frame(h);
        }

        public static IntPtr RootAt(Point p) => GetAncestor(WindowFromPoint(p), 2);

        public static int HitTest(IntPtr h, Point p)
        {
            SendMessageTimeout(h, 0x84, IntPtr.Zero, (IntPtr)((p.Y << 16) | (p.X & 0xFFFF)), 2, 2000, out IntPtr result);
            return (int)(long)result;
        }

        /// <summary>The top-level windows, topmost first.</summary>
        public static List<IntPtr> ZOrder()
        {
            var all = new List<IntPtr>();
            for (IntPtr h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero && all.Count < 5000; h = GetWindow(h, 2)) all.Add(h);
            return all;
        }

        /// <summary>Brings a window to the top of the ordinary ones, without activating it.</summary>
        public static void Raise(IntPtr h)
        {
            SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x13);
            SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x13);
        }

        // ── Windows' snap setting ────────────────────────────────────────────────

        public static bool SnapSetting
        {
            get { int on = 0; if (!SystemParametersInfo(0x82, 0, ref on, 0)) throw new Win32Exception(); return on != 0; }
            set { if (!SystemParametersInfo(0x83, value ? 1u : 0u, IntPtr.Zero, 0)) throw new Win32Exception(); }
        }

        // ── Screen ───────────────────────────────────────────────────────────────

        public static string TryResolution(int width, int height)
        {
            var dm = new DEVMODE { size = (short)Marshal.SizeOf(typeof(DEVMODE)) };
            if (!EnumDisplaySettings(null, -1, ref dm)) return "EnumDisplaySettings failed";
            if (dm.width == width && dm.height == height) return "already " + width + "x" + height;
            string was = dm.width + "x" + dm.height;
            dm.width = width; dm.height = height; dm.fields = 0x80000 | 0x100000;
            return was + " -> " + width + "x" + height + ": result " + ChangeDisplaySettings(ref dm, 0);
        }

        public static Bitmap Shot(Rectangle area)
        {
            var picture = new Bitmap(area.Width, area.Height);
            using (Graphics g = Graphics.FromImage(picture))
            {
                IntPtr to = g.GetHdc(), from = GetDC(IntPtr.Zero);
                try { BitBlt(to, 0, 0, area.Width, area.Height, from, area.X, area.Y, 0x00CC0020 | 0x40000000); }
                finally { ReleaseDC(IntPtr.Zero, from); g.ReleaseHdc(to); }
            }
            return picture;
        }

        // ── Mouse and keyboard ───────────────────────────────────────────────────

        public static bool ButtonHeld { get; private set; }

        public static Point Cursor { get { GetCursorPos(out Point p); return p; } }

        private static void Send(INPUT input)
        {
            if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT))) != 1)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "SendInput was refused");
        }

        private static void Mouse(uint flags, int x = 0, int y = 0)
            => Send(new INPUT { type = 0, u = new INPUTUNION { mouse = new MOUSEINPUT { dx = x, dy = y, flags = flags } } });

        public static void MoveTo(Point p)
        {
            int left = GetSystemMetrics(76), top = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79);
            int x = (int)(((p.X - left) * 65536L + 32768) / width), y = (int)(((p.Y - top) * 65536L + 32768) / height);
            Mouse(0x0001 | 0x8000 | 0x4000, x, y); // move, absolute, virtual desk
            // Rounded to a neighbouring pixel: put exactly there.
            if (Cursor != p) { SetCursorPos(p.X, p.Y); Mouse(0x0001); }
        }

        /// <summary>Moves in steps, as a hand does.</summary>
        public static void Glide(Point to, int steps = 25, int stepMs = 15)
        {
            Point from = Cursor;
            for (int i = 1; i <= steps; i++)
            {
                MoveTo(new Point(from.X + (to.X - from.X) * i / steps, from.Y + (to.Y - from.Y) * i / steps));
                Thread.Sleep(stepMs);
            }
        }

        public static void Press() { Mouse(0x0002); ButtonHeld = true; Thread.Sleep(150); }
        public static void Release() { if (!ButtonHeld) return; Mouse(0x0004); ButtonHeld = false; Thread.Sleep(50); }

        public static void Key(ushort vk, bool down)
            => Send(new INPUT { type = 1, u = new INPUTUNION { key = new KEYBDINPUT { vk = vk, flags = down ? 0u : 2u } } });

        public static void Tap(ushort vk) { Key(vk, true); Thread.Sleep(60); Key(vk, false); }
    }
}
