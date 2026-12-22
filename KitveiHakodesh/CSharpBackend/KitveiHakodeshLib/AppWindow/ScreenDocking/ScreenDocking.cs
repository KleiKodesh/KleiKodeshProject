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
    // Screen docking - optional. A host attaches its windows (Attach for tab windows,
    // AttachWindow for tool windows) and they dock on the screen the way Windows Snap places
    // windows, reached by dragging tabs; nothing here runs for a window never attached.
    //
    //   ScreenDocking.cs            attaching windows, the host, the window messages
    //   ScreenDocking.TabDrag.cs    a tab dragged out of a strip: where it goes, the drop
    //   ScreenDocking.WindowMoves.cs a whole window moved by its title bar
    //   ScreenDocking.DockGuide.cs  the buttons in the center of the window dragged over
    //   ScreenDocking.Zones.cs      which rectangle a drop means
    //   ScreenDocking.Placement.cs  handing it to Windows Snap (.WindowsSnap.cs, .SnapMimic.cs)
    //   ScreenDocking.Api.cs        docking without a drag (hosts, tests)
    //   ScreenDocking.TabDragGhost.cs, .DropPreview.cs, .Native.cs
    // UI thread only.
    public static partial class ScreenDocking
    {
        // ── The windows taking part, and the host ──────────────────────────────────

        private static IScreenDockingHost _host;
        private static readonly List<Form> Windows = new List<Form>();

        /// <summary>
        /// Lets a window take part in screen docking: its tabs can be dragged out to dock on the
        /// screen, and it snaps like any window. <paramref name="host"/>
        /// moves tabs and opens windows for them (one host per process). A tab dragged off the
        /// page's strip reaches it through the window's TabDragOutside (RaisePageTabDrag).
        /// </summary>
        public static void Attach(FluentChromeTabsForm window, IScreenDockingHost host)
        {
            if (window == null) throw new ArgumentNullException(nameof(window));
            _host = host ?? throw new ArgumentNullException(nameof(host));
            if (Windows.Contains(window)) return;
            Windows.Add(window);
            window.ScreenDockingAttached = true;
            window.TabDragOutside += (s, e) => OnTabDragOutside(window, e);
            Join(window);
        }

        /// <summary>
        /// Lets a window without a tab strip (a tool window) take part in screen docking: it docks
        /// like any attached window; let go on a tab strip it
        /// becomes a tab there (IScreenDockingHost.MergeIntoTabs).
        /// </summary>
        public static void AttachWindow(Form window, IScreenDockingHost host)
        {
            if (window == null) throw new ArgumentNullException(nameof(window));
            _host = host ?? throw new ArgumentNullException(nameof(host));
            if (window is FluentChromeTabsForm tabs) { Attach(tabs, host); return; }
            if (Windows.Contains(window)) return;
            Windows.Add(window);
            // Hooked now and again whenever Windows recreates the handle (the hook ends with it).
            if (window.IsHandleCreated) new MessageHook(window);
            window.HandleCreated += (s, e) => new MessageHook(window);
            Join(window);
        }

        private static void Join(Form window)
        {
            window.FormClosed += (s, e) =>
            {
                Forget(window);
                Placer.Forget(window);
                Windows.Remove(window);
                UpdateCompactCaptions();
            };
        }

        // A tool window's move, size and order messages (a tab window's own WndProc forwards them).
        private sealed class MessageHook : NativeWindow
        {
            private readonly Form _window;

            public MessageHook(Form window)
            {
                _window = window;
                AssignHandle(window.Handle);
                window.HandleDestroyed += OnHandleDestroyed;
            }

            // Removes itself: a new hook is made for every handle the window gets, so a
            // handler left behind would pile up (and keep each old hook alive).
            private void OnHandleDestroyed(object sender, EventArgs e)
            {
                _window.HandleDestroyed -= OnHandleDestroyed;
                ReleaseHandle();
            }

            protected override void WndProc(ref Message m)
            {
                BeforeWindowMessage(_window, ref m);
                base.WndProc(ref m);
                AfterWindowMessage(_window, ref m);
            }
        }

        // A window closed: a drag of it, or onto it, is over.
        private static void Forget(Form window)
        {
            if (window == _movingWindow) _movingWindow = null;
            else if (window != _dropWindow && window != _dragSource) return;
            EndTabDragVisuals();
        }

        /// <summary>The floating tab's look: dark or light, and its accent mark. Set by the host.</summary>
        public static bool DarkMode { get; set; }

        public static Color AccentColor { get; set; } = Color.FromArgb(124, 92, 252);

        /// <summary>
        /// Windows' own accent color (Settings > Personalization > Colors), so the guide and the floating
        /// tab look like part of Windows 11 (users, 2026-12-21); the app's accent when Windows has none.
        /// </summary>
        private static Color WindowsAccent
        {
            get
            {
                try
                {
                    // ABGR, as DWM keeps it.
                    if (Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\DWM", "AccentColor", null) is int abgr)
                        return Color.FromArgb(abgr & 0xFF, (abgr >> 8) & 0xFF, (abgr >> 16) & 0xFF);
                }
                catch (Exception swallowed) { ChromeTabsHandledErrors.Report("ScreenDocking.WindowsAccent", swallowed); }
                return AccentColor;
            }
        }

        private static IEnumerable<Form> AllAppWindows() => Windows.ToArray();

        private static bool IsDropTarget(Form window)
            => window != null && !window.IsDisposed && window.Visible && Windows.Contains(window)
               && (_host == null || _host.AcceptsDrops(window));

        // A tool window counts as one tab: dragged out, it moves itself.
        private static int TabCountOf(Form window)
            => window is FluentChromeTabsForm tabs ? (_host?.TabCount(tabs) ?? tabs.Tabs.Count) : 1;

        private static Task<Image> CapturePicture(FluentChromeTabsForm window)
            => _host?.CaptureTabPicture(window) ?? Task.FromResult<Image>(null);

        private static void MoveTab(FluentChromeTabsForm source, FluentTab tab, Form target, int position)
        {
            if (target is FluentChromeTabsForm tabs) _ = _host?.MoveTabAsync(source, tab, tabs, position);
        }

        private static void OpenWindowForTab(FluentChromeTabsForm source, FluentTab tab, Action<Form> place)
            => _host?.OpenWindowForTab(source, tab, place);

        // Every tab of a window into another, in order (the source closes when its last one leaves).
        private static async Task MergeWindowIntoAsync(FluentChromeTabsForm source, List<FluentTab> tabs, FluentChromeTabsForm target, int position)
        {
            for (int i = 0; i < tabs.Count; i++)
            {
                if (_host == null || source.IsDisposed || target.IsDisposed) return;
                // A failed move leaves that tab (and the rest) where they were.
                if (!await _host.MoveTabAsync(source, tabs[i], target, position < 0 ? -1 : position + i)) return;
            }
        }

        // ── Window messages of attached windows (FluentChromeTabsForm.WndProc, or a hook for a tool window) ─────────

        // Before the window handles the message: only for windows Windows could not snap (SnapMimic).
        internal static void BeforeWindowMessage(Form window, ref Message m)
        {
            const int WM_SIZING = 0x0214, WM_MOVING = 0x0216;
            if (m.LParam == IntPtr.Zero || (m.Msg != WM_SIZING && m.Msg != WM_MOVING)) return;
            var proposed = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
            if (m.Msg == WM_SIZING) Placer.OnSizing(window, m.WParam.ToInt32(), ref proposed);
            else Placer.OnMoving(window, ref proposed);
            Marshal.StructureToPtr(proposed, m.LParam, false);
        }

        // After it: a title-bar move over the drop zones, and its end.
        internal static void AfterWindowMessage(Form window, ref Message m)
        {
            const int WM_MOVING = 0x0216, WM_EXITSIZEMOVE = 0x0232, WM_WINDOWPOSCHANGED = 0x0047;
            if (m.Msg == WM_MOVING) OnWindowMoving(window);
            else if (m.Msg == WM_EXITSIZEMOVE)
            {
                Placer.OnSized(window);
                OnWindowMoveEnded(window);
                Mimic.ForgetMoveAfterDrop(window);
            }
            else if (m.Msg == WM_WINDOWPOSCHANGED)
            {
                if (NativeMethods.IsZoomed(m.HWnd)) Mimic.OnMaximized(window);
                WindowsSnapPlacer.OnPlaced(window);
                UpdateCompactCaptionsSoon(window);
            }
        }
    }
}
