using System;
using System.Runtime.InteropServices;

namespace KitveiHakodeshLib.AppWindow
{
    internal static class NativeMethods
    {
        internal const int WM_NCCALCSIZE = 0x0083;
        internal const int WM_NCHITTEST = 0x0084;
        internal const int WM_NCACTIVATE = 0x0086;
        internal const int WM_NCMOUSEMOVE = 0x00A0;
        internal const int WM_NCLBUTTONDOWN = 0x00A1;
        internal const int WM_NCLBUTTONDBLCLK = 0x00A3;
        internal const int WM_NCLBUTTONUP = 0x00A2;
        internal const int WM_NCRBUTTONUP = 0x00A5;
        internal const int WM_NCMOUSELEAVE = 0x02A2;
        internal const int WM_SYSCOMMAND = 0x0112;
        internal const int WM_SIZE = 0x0005;
        internal const int WM_GETMINMAXINFO = 0x0024;

        internal const int SIZE_RESTORED = 0;
        internal const int SIZE_MINIMIZED = 1;
        internal const int SIZE_MAXIMIZED = 2;

        internal const int HTCLIENT = 1;
        internal const int HTCAPTION = 2;
        internal const int HTMINBUTTON = 8;
        internal const int HTMAXBUTTON = 9;
        internal const int HTTOP = 12;
        internal const int HTCLOSE = 20;
        // The full-screen caption button reuses the (unused) help-button code: a real caption
        // code, so the same non-client hover/press/click path as min/max/close handles it.
        internal const int HTHELP = 21;

        internal const int SM_CYSIZEFRAME = 33;
        internal const int SM_CXPADDEDBORDER = 92;

        internal const int DWMWA_USE_IMMERSIVE_DARK_MODE_OLD = 19;
        internal const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
        internal const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        internal const int DWMWCP_ROUNDSMALL = 3;

        internal const uint SWP_NOSIZE = 0x0001;
        internal const uint SWP_NOMOVE = 0x0002;
        internal const uint SWP_NOZORDER = 0x0004;
        internal const uint SWP_NOACTIVATE = 0x0010;
        internal const uint SWP_FRAMECHANGED = 0x0020;

        internal const uint TPM_RETURNCMD = 0x0100;
        internal const uint GA_ROOT = 2;

        internal const uint TME_LEAVE = 0x0002;
        internal const uint TME_NONCLIENT = 0x0010;

        internal const int VK_CONTROL = 0x11;

        internal const int WM_TABLET_QUERYSYSTEMGESTURESTATUS = 0x02CC;
        internal const int TABLET_DISABLE_PRESSANDHOLD = 0x00000001;
        internal const int TABLET_DISABLE_FLICKS = 0x00010000;

        // GetMessageExtraInfo signature Windows stamps on mouse messages it synthesized
        // from touch or pen input (documented as MI_WP_SIGNATURE / its mask).
        private const long MI_WP_SIGNATURE = 0xFF515700;
        private const long MI_SIGNATURE_MASK = 0xFFFFFF00;

        /// <summary>True while handling a mouse message that Windows promoted from touch or pen input.</summary>
        internal static bool IsPromotedTouchMessage()
        {
            return ((long) GetMessageExtraInfo() & MI_SIGNATURE_MASK) == MI_WP_SIGNATURE;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct RECT
        {
            public int left, top, right, bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct NCCALCSIZE_PARAMS
        {
            public RECT rgrc0, rgrc1, rgrc2;
            public IntPtr lppos;
        }


        [StructLayout(LayoutKind.Sequential)]
        internal struct MARGINS
        {
            public int left, right, top, bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct POINT
        {
            public int x, y;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct MINMAXINFO
        {
            public POINT ptReserved;
            public POINT ptMaxSize;
            public POINT ptMaxPosition;
            public POINT ptMinTrackSize;
            public POINT ptMaxTrackSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct TRACKMOUSEEVENT
        {
            public uint cbSize;
            public uint dwFlags;
            public IntPtr hwndTrack;
            public uint dwHoverTime;
        }

        [DllImport("dwmapi.dll")]
        internal static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);

        [DllImport("dwmapi.dll")]
        internal static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        [DllImport("user32.dll")]
        internal static extern int GetSystemMetrics(int index);

        [DllImport("user32.dll")]
        internal static extern short GetKeyState(int virtualKey);

        [DllImport("user32.dll")]
        internal static extern uint GetDpiForWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        internal static extern int GetSystemMetricsForDpi(int index, uint dpi);

        internal const int WM_DPICHANGED = 0x02E0;

        [DllImport("user32.dll")]
        internal static extern bool IsZoomed(IntPtr hwnd);

        [DllImport("user32.dll")]
        internal static extern bool IsIconic(IntPtr hwnd);

        [DllImport("user32.dll")]
        internal static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetSystemMenu(IntPtr hwnd, bool revert);

        [DllImport("user32.dll")]
        internal static extern int TrackPopupMenuEx(IntPtr hmenu, uint flags, int x, int y, IntPtr hwnd, IntPtr lptpm);

        [DllImport("user32.dll")]
        internal static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        internal static extern IntPtr WindowFromPoint(POINT point);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

        [DllImport("user32.dll")]
        internal static extern bool TrackMouseEvent(ref TRACKMOUSEEVENT tme);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetMessageExtraInfo();

        internal const uint GW_HWNDNEXT = 2;

        [DllImport("user32.dll")]
        internal static extern IntPtr GetTopWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);

        [DllImport("user32.dll")]
        internal static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", EntryPoint = "GetWindowLong")]
        internal static extern int GetWindowLongInt(IntPtr hWnd, int index);

        internal const int GWL_EXSTYLE_INDEX = -20;
        internal const int WS_EX_TRANSPARENT = 0x20;

        [DllImport("user32.dll")]
        internal static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll")]
        internal static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("user32.dll")]
        internal static extern bool GetClientRect(IntPtr hWnd, out RECT rect);

        /// <summary>A window that hides nothing: the mouse passes through it (an overlay), or it is cloaked (another virtual desktop, a suspended app).</summary>
        public static bool IsSeeThrough(IntPtr hwnd)
        {
            const int DWMWA_CLOAKED = 14;
            if ((GetWindowLongInt(hwnd, GWL_EXSTYLE_INDEX) & WS_EX_TRANSPARENT) != 0) return true;
            return DwmGetWindowAttributeInt(hwnd, DWMWA_CLOAKED, out int cloaked, sizeof(int)) == 0 && cloaked != 0;
        }

        [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
        private static extern int DwmGetWindowAttributeInt(IntPtr hwnd, int attribute, out int value, int size);
    }
}
